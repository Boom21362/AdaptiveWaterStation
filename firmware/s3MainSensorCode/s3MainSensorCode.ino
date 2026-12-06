#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DHT.h>
#include <HX711.h>
#include "secrets.h"
#include <StationCloud.h>

// =========================================================================
// 1. PIN DEFINITIONS (ESP32-WROOM)
// =========================================================================
#define DHTPIN 4                      // DHT11 / HW-507 Data
#define DHTTYPE DHT11
const int CAM_RX_PIN          = 16;   // Serial2 RX2 -> Connect to CAM U0T (TX)
const int CAM_TX_PIN          = 17;   // Serial2 TX2 -> Connect to CAM U0R (RX)
const int ULTRASONIC_TRIG_PIN = 21;   // HC-SR04 TRIG
const int ULTRASONIC_ECHO_PIN = 22;   // HC-SR04 ECHO
const int SENSOR_PIN_FLOW     = 19;   // YF-S401 Flow sensor yellow wire
const int LOADCELL_DOUT_PIN   = 25;   // HX711 DT
const int LOADCELL_SCK_PIN    = 26;   // HX711 SCK
const int RELAY_PIN           = 27;   // CW-025 1-Channel 5V Relay IN

// =========================================================================
// 2. TUNING & SAFETY THRESHOLDS
// =========================================================================
const bool  RELAY_ACTIVE_LOW     = false;  // CW-025 is Active-HIGH (HIGH = ON, LOW = OFF)
const bool  ENABLE_SAFETY_CUTOFF = false;  // false = run continuously until bottle is removed
const float START_MIN_CM         = 2.0;    // Ignore < 2 cm ultrasonic blind spot
const float START_MAX_CM         = 12.0;   // Bottle detected threshold
const float STOP_CLEAR_CM        = 15.0;   // Hysteresis clear threshold (+3 cm gap)
const unsigned long MAX_FILL_MS  = 20000;  // 20s optional safety timeout
const float MAX_FILL_ML          = 500.0;  // 500 mL optional safety volume cap
const float YFS401_FACTOR        = 98.0;   // 98 Hz = 1 L/min (5880 pulses/L)
float CAL_FACTOR_GRAMS           = 420.0;  // Load cell calibration factor

DHT dht(DHTPIN, DHTTYPE);
HX711 scale;
WebServer server(80);

// --- CLIMATE STATE ---
float airHumidity = NAN;
float airTemp     = NAN;
bool dhtHealthy   = false;

// --- ULTRASONIC, PUMP & SESSION STATE ---
float currentDistanceCm        = -1.0;
bool rawInZone                 = false;
bool obstaclePresent           = false;
bool pumpRunning               = false;
bool bottleFullLatch           = false;
unsigned long bottleCount      = 0;
unsigned long pumpStartMs      = 0;
unsigned long lastUltrasonicMs = 0;

// --- YF-S401 FLOW SENSOR STATE ---
volatile unsigned long totalFlowPulses = 0;
unsigned long lastSecondPulses         = 0;
unsigned long sessionStartPulses       = 0;
float flowRateLmin                     = 0.0;
float totalWaterML                     = 0.0;
float sessionWaterML                   = 0.0;
unsigned long lastFlowRead             = 0;

// --- 1KG LOAD CELL (HX711) STATE ---
float currentMassGrams = 0.0;
long currentMassRaw    = 0;

// --- CAMERA STATE (Serial2: RX2=16, TX2=17) ---
// Increased buffer to 65000 bytes to cleanly hold high-quality VGA frames
const size_t MAX_JPG     = 65000;
uint8_t* latestBottleJpg = nullptr;
size_t latestBottleLen   = 0;
uint8_t* liveJpg         = nullptr;
size_t liveLen           = 0;
bool cameraHealthy       = false;

// =========================================================================
// 3. HARDWARE HELPERS
// =========================================================================
void IRAM_ATTR handleFlowInterrupt() {
  totalFlowPulses++;
}

void setPump(bool turnOn) {
  pumpRunning = turnOn;
  if (RELAY_ACTIVE_LOW) {
    digitalWrite(RELAY_PIN, turnOn ? LOW : HIGH);
  } else {
    digitalWrite(RELAY_PIN, turnOn ? HIGH : LOW);
  }

  if (turnOn) {
    pumpStartMs = millis();
    if (pumpStartMs == 0) pumpStartMs = 1; // Reserve 0 for idle state
  } else {
    pumpStartMs = 0;
  }
}

float readUltrasonicCm() {
  digitalWrite(ULTRASONIC_TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(ULTRASONIC_TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(ULTRASONIC_TRIG_PIN, LOW);

  unsigned long duration = pulseIn(ULTRASONIC_ECHO_PIN, HIGH, 20000);
  if (duration == 0) return -1.0;
  return (duration * 0.0343f) / 2.0f;
}

bool checkCameraStatus() {
  while (Serial2.available()) Serial2.read();
  Serial.println("[DIAGNOSTIC] Sending Ping ('P') to ESP32-CAM...");
  Serial2.write('P');

  unsigned long start = millis();
  String response = "";
  while (millis() - start < 1500) {
    if (Serial2.available()) {
      response += (char)Serial2.read();
      if (response.indexOf("PONG") != -1) return true;
      if (response.indexOf("CAM_INIT_FAIL") != -1) {
        Serial.println("[DIAGNOSTIC] CAM replied: CAM_INIT_FAIL");
        return false;
      }
    }
  }
  return false;
}

bool requestPhotoFromCam(uint8_t* destBuf, size_t* destLen) {
  if (!destBuf) return false;
  while (Serial2.available()) Serial2.read();

  Serial2.write('C');

  unsigned long start = millis();
  int match = 0;
  const char* hdr = "JPG!";
  while (millis() - start < 3500) { // Increased timeout slightly for VGA transfers
    if (Serial2.available()) {
      char c = Serial2.read();
      if (c == hdr[match]) {
        match++;
        if (match == 4) break;
      } else {
        match = (c == hdr[0]) ? 1 : 0;
      }
    }
  }
  if (match != 4) return false;

  uint32_t imgSize = 0;
  if (Serial2.readBytes((uint8_t*)&imgSize, 4) != 4) return false;
  if (imgSize == 0 || imgSize > MAX_JPG) return false;

  size_t got = Serial2.readBytes(destBuf, imgSize);
  if (got != imgSize) return false;

  *destLen = imgSize;
  return true;
}

void sendJpeg(const uint8_t* buf, size_t len) {
  server.sendHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  server.send_P(200, "image/jpeg", (const char*)buf, len);
}

// =========================================================================
// 4. WEB DASHBOARD & AI CONTROL ENDPOINTS
// =========================================================================
void handleRoot() {
  String statusText    = obstaclePresent ? (bottleFullLatch ? "BOTTLE FULL (Locked)" : "BOTTLE PRESENT (Filling)") : "CLEAR (Standby)";
  String pumpText      = pumpRunning ? "<span style='color:#00ff88;'>RUNNING</span>" : "<span style='color:#dc3545;'>OFF</span>";
  String camStatusText = cameraHealthy ? "<span style='color:#28a745;'>ONLINE</span>" : "<span style='color:#dc3545;'>OFFLINE</span>";
  String awsStatusText = cloudConnected() ? "<span style='color:#28a745;'>CONNECTED</span>" : "<span style='color:#ffc107;'>BUFFERING (" + String(cloudBuffered()) + ")</span>";
  String dhtStatusText = dhtHealthy ? "<span style='color:#28a745;'>ONLINE</span>" : "<span style='color:#dc3545;'>OFFLINE</span>";
  String distDisplay   = (currentDistanceCm < 0) ? "Clear" : String(currentDistanceCm, 1) + " cm";

  String html = "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                "<style>body{font-family:sans-serif;text-align:center;background:#111;color:#eee;padding:20px;}"
                "img{max-width:100%; width:480px; height:auto; object-fit:contain; border-radius:8px; border:2px solid #444; margin:10px 0;}"
                ".card{background:#222;padding:12px 16px;border-radius:8px;margin:8px;border:1px solid #333;min-width:125px;}"
                "button{padding:10px 16px;font-size:15px;border-radius:6px;cursor:pointer;background:#007bff;color:white;border:none;margin:5px;}</style></head><body>"
                "<h2>Smart Water Dispenser (WROOM + Ultrasonic + Pump + AWS)</h2>"
                "<p>AWS Cloud: <b>" + awsStatusText + "</b> | Camera: <b>" + camStatusText + "</b> | Climate: <b>" + dhtStatusText + "</b></p>"
                "<p>Bay: <b>" + statusText + "</b> | Pump: <b>" + pumpText + "</b> | Total Bottles: <b>" + String(bottleCount) + "</b></p>"
                "<div style='display:flex; justify-content:center; flex-wrap:wrap;'>"
                  "<div class='card'>Distance<br><b style='font-size:22px; color:#9b59b6;'>" + distDisplay + "</b></div>"
                  "<div class='card'>Flow Rate<br><b style='font-size:22px; color:#00ff88;'>" + String(flowRateLmin, 2) + " L/min</b></div>"
                  "<div class='card'>Session / Total<br><b style='font-size:20px; color:#ffc107;'>" + String(sessionWaterML, 0) + " / " + String(totalWaterML, 0) + " mL</b></div>"
                  "<div class='card'>Bottle Mass<br><b style='font-size:22px; color:#e83e8c;'>" + String(currentMassGrams, 1) + " g</b></div>"
                  "<div class='card'>Humidity<br><b style='font-size:22px; color:#00d2fc;'>" + (isnan(airHumidity) ? "N/A" : String(airHumidity, 1) + "%") + "</b></div>"
                  "<div class='card'>Temp<br><b style='font-size:22px; color:#ff7b00;'>" + (isnan(airTemp) ? "N/A" : String(airTemp, 1) + "&deg;C") + "</b></div>"
                "</div>"
                "<h3>Latest Bottle Snapshot</h3>";

  if (latestBottleLen == 0) {
    html += "<p style='color:#888;'>No photo captured yet.</p>";
  } else {
    html += "<img src='/latest.jpg?t=" + String(millis()) + "'><br>";
  }

  html += "<button onclick=\"location.reload()\">Refresh</button>"
          "<button style='background:#dc3545;' onclick=\"fetch('/pump/stop').then(()=>location.reload())\">STOP Pump</button>"
          "<button style='background:#444;' onclick=\"location.href='/reset_flow'\">Reset mL</button>"
          "<button style='background:#28a745;' onclick=\"location.href='/tare'\">Tare Scale</button>"
          "</body></html>";
  server.send(200, "text/html", html);
}

void handleLatestJpg() {
  if (latestBottleLen == 0) {
    server.send(404, "text/plain", "No snapshot captured yet!");
    return;
  }
  sendJpeg(latestBottleJpg, latestBottleLen);
}

// Polled by Laptop Python AI model to inspect live water level
void handleLiveJpg() {
  if (!requestPhotoFromCam(liveJpg, &liveLen)) {
    cloudFaultIf("CAM_FAULT", true, 5);
    server.send(500, "text/plain", "CAM UART timeout");
    return;
  }
  cameraHealthy = true;
  cloudFaultIf("CAM_FAULT", false, 5);
  sendJpeg(liveJpg, liveLen);
}

// Called by Laptop AI (/valve/close or /pump/stop) when bottle is full
void handlePumpStop() {
  setPump(false);
  bottleFullLatch = true;
  Serial.println("[AI / MANUAL] Stop command received -> PUMP LOCKED OFF until bottle removed.");
  server.send(200, "application/json", "{\"status\":\"stopped\",\"latch\":true}");
}

// JSON telemetry endpoint for Laptop AI script
void handleStatusJson() {
  String json = "{";
  json += "\"distance_cm\":" + String(currentDistanceCm, 1) + ",";
  json += "\"bottle_present\":" + String(obstaclePresent ? "true" : "false") + ",";
  json += "\"pump_running\":" + String(pumpRunning ? "true" : "false") + ",";
  json += "\"full_latch\":" + String(bottleFullLatch ? "true" : "false") + ",";
  json += "\"session_ml\":" + String(sessionWaterML, 1) + ",";
  json += "\"mass_g\":" + String(currentMassGrams, 1) + ",";
  json += "\"bottle_count\":" + String(bottleCount);
  json += "}";
  server.send(200, "application/json", json);
}

void handleResetFlow() {
  totalWaterML = 0.0;
  sessionWaterML = 0.0;
  server.sendHeader("Location", "/");
  server.send(303);
}

void handleTare() {
  if (scale.is_ready()) {
    scale.tare();
    Serial.println("[SCALE] Tared to 0.0 g!");
  }
  server.sendHeader("Location", "/");
  server.send(303);
}

// =========================================================================
// 5. SETUP
// =========================================================================
void setup() {
  Serial.begin(115200);
  delay(500);

  // Initialize Relay OFF first to prevent startup click
  digitalWrite(RELAY_PIN, RELAY_ACTIVE_LOW ? HIGH : LOW);
  pinMode(RELAY_PIN, OUTPUT);

  // Initialize ESP32-CAM UART2 (RX2=16, TX2=17)
  Serial2.begin(115200, SERIAL_8N1, CAM_RX_PIN, CAM_TX_PIN);
  Serial2.setTimeout(3000); // Increased timeout for heavier VGA transfers

  latestBottleJpg = (uint8_t*)malloc(MAX_JPG);
  liveJpg         = (uint8_t*)malloc(MAX_JPG);

  // Initialize Sensors
  dht.begin();
  pinMode(ULTRASONIC_TRIG_PIN, OUTPUT);
  digitalWrite(ULTRASONIC_TRIG_PIN, LOW);
  pinMode(ULTRASONIC_ECHO_PIN, INPUT);

  pinMode(SENSOR_PIN_FLOW, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(SENSOR_PIN_FLOW), handleFlowInterrupt, FALLING);
  lastFlowRead = millis();

  // Initialize 1kg Load Cell (HX711)
  scale.begin(LOADCELL_DOUT_PIN, LOADCELL_SCK_PIN);
  scale.set_scale(CAL_FACTOR_GRAMS);
  if (scale.wait_ready_timeout(500)) {
    scale.tare();
    Serial.println("[SCALE] HX711 Ready & Tared to 0g!");
  } else {
    Serial.println("[SCALE WARN] HX711 not detected (check GPIO 25/26).");
  }

  // Start Wi-Fi, SNTP Clock & AWS IoT Core
  Serial.println("[CLOUD] Starting Wi-Fi, SNTP, and AWS IoT Core...");
  cloudBegin("AWS01", WIFI_SSID, WIFI_PASSWORD, AWS_IOT_ENDPOINT,
             AWS_CERT_CA, AWS_CERT_CRT, AWS_CERT_PRIVATE);

  Serial.print("OPEN DASHBOARD IN BROWSER: http://");
  Serial.println(WiFi.localIP());

  // Initial Diagnostics
  cameraHealthy = checkCameraStatus();
  cloudFaultIf("CAM_FAULT", !cameraHealthy, 5);

  // =========================================================================
  // AUTOMATIC VGA STARTUP HANDSHAKE
  // =========================================================================
  if (cameraHealthy) {
    Serial.println("[STARTUP] Auto-initializing ESP32-CAM to VGA resolution ('4')...");
    while (Serial2.available()) Serial2.read(); // Flush stale bytes
    Serial2.write('4');                         // Sends VGA command to CAM

    // Non-blocking serial printer helper to verify resolution confirmation
    unsigned long startWait = millis();
    while (millis() - startWait < 2500) {       // Wait up to 2.5 seconds
      while (Serial2.available()) {
        Serial.write(Serial2.read());
      }
    }
    Serial.println("\n[STARTUP] VGA configuration complete.");
  } else {
    Serial.println("[STARTUP WARN] Camera offline, skipping auto-VGA setup.");
  }

  Serial.println("Type '?' in Serial Monitor for the command menu.");

  float testH = dht.readHumidity();
  float testT = dht.readTemperature();
  dhtHealthy = (!isnan(testH) && !isnan(testT));
  cloudFaultIf("SHT_FAULT", !dhtHealthy, 5);

  // Register HTTP Endpoints
  server.on("/", handleRoot);
  server.on("/latest.jpg", handleLatestJpg);
  server.on("/live.jpg", handleLiveJpg);
  server.on("/pump/stop", handlePumpStop);
  server.on("/valve/close", handlePumpStop); // Alias for AI script
  server.on("/status", handleStatusJson);
  server.on("/reset_flow", handleResetFlow);
  server.on("/tare", handleTare);
  server.begin();
}

// =========================================================================
// 6. MAIN LOOP
// =========================================================================
void loop() {
  server.handleClient();
  // cloudLoop(); // Uncomment when ready to enable AWS IoT Core keep-alive loop

  unsigned long now = millis();

  // 1. Poll HC-SR04 Ultrasonic every 100ms with Hysteresis (12cm ON / 15cm OFF)
  static int clearStreak = 0;
  if (now - lastUltrasonicMs >= 100) {
    lastUltrasonicMs = now;
    currentDistanceCm = readUltrasonicCm();

    if (!rawInZone) {
      if (currentDistanceCm >= START_MIN_CM && currentDistanceCm <= START_MAX_CM) {
        rawInZone = true;
        clearStreak = 0;
      }
    } else {
      if (currentDistanceCm < 0.0f || currentDistanceCm > STOP_CLEAR_CM) {
        clearStreak++;
        // Require 2 clear readings (200ms) to ignore single-frame ultrasonic glitches
        if (clearStreak >= 2) {
          rawInZone = false;
          if (pumpRunning) {
            setPump(false);
            Serial.println("[ULTRASONIC] Bottle removed -> PUMP OFF immediately.");
          }
        }
      } else {
        clearStreak = 0;
      }
    }
  }

  // 2. Presence Confirmation (1s guard via StationCloud) + Pump Trigger
  CloudPresence edge = cloudBottleSeen(rawInZone);
  if (edge == CLOUD_BOTTLE_ARRIVED) {
    obstaclePresent = true;
    bottleCount++;
    sessionStartPulses = totalFlowPulses;
    sessionWaterML = 0.0;
    Serial.printf("\n[ULTRASONIC] Bottle #%lu Confirmed at %.1f cm!\n", bottleCount, currentDistanceCm);

    if (!bottleFullLatch) {
      setPump(true);
      Serial.println("[PUMP] Started filling.");
    }

    if (cameraHealthy) {
      bool ok = requestPhotoFromCam(latestBottleJpg, &latestBottleLen);
      cloudFaultIf("CAM_FAULT", !ok, 5);
    }
  } else if (edge == CLOUD_BOTTLE_LEFT) {
    obstaclePresent = false;
    setPump(false);
    bottleFullLatch = false;
    Serial.println("[ULTRASONIC] Bottle Removed -> PUMP OFF & LATCH RESET (AWS summary queued).");
  }

  // 3. Optional Safety Cutoff (disabled when ENABLE_SAFETY_CUTOFF is false)
  if (ENABLE_SAFETY_CUTOFF && pumpRunning && pumpStartMs > 0) {
    unsigned long currentMs = millis();
    unsigned long elapsedFillMs = (currentMs >= pumpStartMs) ? (currentMs - pumpStartMs) : 0;

    if ((elapsedFillMs >= MAX_FILL_MS) || (sessionWaterML >= MAX_FILL_ML)) {
      setPump(false);
      bottleFullLatch = true;
      Serial.printf("[SAFETY] Cutoff triggered (%.1f mL / %lu ms) -> PUMP LOCKED OFF!\n",
                    sessionWaterML, elapsedFillMs);
    }
  }

  // 4. Flow Sensor + Load Cell update every 1000ms
  if (now - lastFlowRead >= 1000) {
    unsigned long elapsed = now - lastFlowRead;
    lastFlowRead = now;

    noInterrupts();
    unsigned long currentTotalPulses = totalFlowPulses;
    interrupts();

    unsigned long deltaPulses = currentTotalPulses - lastSecondPulses;
    lastSecondPulses = currentTotalPulses;

    float hz = (deltaPulses * 1000.0f) / (float)elapsed;
    flowRateLmin = hz / YFS401_FACTOR;
    float deltaML = (deltaPulses * 1000.0f) / (YFS401_FACTOR * 60.0f);
    totalWaterML += deltaML;
    if (obstaclePresent) {
      sessionWaterML += deltaML;
    }

    cloudSetFlowPulses(currentTotalPulses);

    if (scale.is_ready()) {
      currentMassRaw = scale.read();
      currentMassGrams = scale.get_units(1);
    }

    // Stream cumulative bottleCount inside mass_raw every second
    cloudSetMass(currentMassGrams, bottleCount);
  }

  // 5. Climate (DHT11) update every 2.5 seconds
  static unsigned long lastDHTRead = 0;
  if (now - lastDHTRead > 2500) {
    lastDHTRead = now;
    float h = dht.readHumidity();
    float t = dht.readTemperature();

    if (isnan(h) || isnan(t)) {
      if (dhtHealthy) {
        dhtHealthy = false;
        cloudFaultIf("SHT_FAULT", true, 5);
      }
      airHumidity = NAN;
      airTemp = NAN;
    } else {
      if (!dhtHealthy) {
        dhtHealthy = true;
        cloudFaultIf("SHT_FAULT", false, 5);
      }
      airHumidity = h;
      airTemp = t;
      cloudSetClimate(airTemp, airHumidity);
    }
  }

  // 6. Enhanced Serial Monitor Commands (WROOM + Pass-Through to CAM)
  if (Serial.available()) {
    char key = Serial.read();

    // --- FORWARDED TO ESP32-CAM ---
    if (key == 'p' || key == 'P') {
      Serial.println("\n[WROOM] Sending Manual Ping to CAM...");
      cameraHealthy = checkCameraStatus();
      cloudFaultIf("CAM_FAULT", !cameraHealthy, 5);
      if (cameraHealthy) {
        Serial.println("[CAM -> WROOM] >>> PONG! Camera is online.");
      } else {
        Serial.println("[CAM -> WROOM] >>> NO RESPONSE / CAM OFFLINE!");
      }
    } 
    else if (key == 'c' || key == 'C') {
      Serial.println("\n[WROOM] Requesting Snapshot from CAM...");
      if (requestPhotoFromCam(latestBottleJpg, &latestBottleLen)) {
        cameraHealthy = true;
        cloudFaultIf("CAM_FAULT", false, 5);
        Serial.printf("[CAM -> WROOM] Success! Captured %u bytes.\n", (unsigned)latestBottleLen);
      } else {
        cloudFaultIf("CAM_FAULT", true, 5);
        Serial.println("[CAM -> WROOM] Capture failed or timed out.");
      }
    }
    else if (key == 'd' || key == 'D' || key == 'r' || key == 'R' || (key >= '1' && key <= '5')) {
      Serial.printf("\n[WROOM] Forwarding '%c' to CAM...\n", key);
      while (Serial2.available()) Serial2.read();
      Serial2.write(key);

      unsigned long startWait = millis();
      unsigned long lastRx = millis();
      bool gotData = false;

      while (millis() - startWait < 2500) { // Increased wait for heavy resolution changes
        while (Serial2.available()) {
          Serial.write(Serial2.read());
          lastRx = millis();
          gotData = true;
        }
        if (gotData && (millis() - lastRx > 150)) break;
      }
      if (!gotData) {
        Serial.println("[WROOM] No reply from CAM.");
      }
    }

    // --- LOCAL WROOM COMMANDS ---
    else if (key == 's' || key == 'S') {
      setPump(false);
      bottleFullLatch = true;
      Serial.println("[MANUAL] Pump stopped & locked.");
    } 
    else if (key == 't' || key == 'T') {
      if (scale.is_ready()) {
        scale.tare();
        Serial.println("[SCALE] Tared to 0.0 g!");
      }
    } 
    else if (key == 'x' || key == 'X') {
      totalWaterML = 0.0;
      sessionWaterML = 0.0;
      Serial.println("[FLOW] Reset water mL to 0.");
    }
    else if (key == '?') {
      Serial.println("\n=== COMMAND MENU ===");
      Serial.println(" P   : Ping Camera");
      Serial.println(" C   : Take Photo");
      Serial.println(" D   : Cam Diagnostics");
      Serial.println(" R   : Cam Resolution Menu");
      Serial.println(" 1-5 : Set Cam Resolution");
      Serial.println(" S   : Stop Pump");
      Serial.println(" T   : Tare Scale");
      Serial.println(" X   : Reset mL Counter");
      Serial.println("====================\n");
    }
  }
}
