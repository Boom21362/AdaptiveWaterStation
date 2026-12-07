#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DHT.h>
#include <HX711.h>
#include "secrets.h"
#include "config.h"
#include <StationCloud.h>
#include <atomic>
#include "VisionMqtt.h"
#include "LatencySamples.h"
#include "CamFrameReader.h"
#include "FillGuard.h"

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
// One frame buffer only. This board has no PSRAM, and the TLS connection to AWS needs ~45 KB of heap
// on top of Wi-Fi; two 65 KB buffers left too little ("PEM - Failed to allocate memory").
// Must match MAX_JPEG_BYTES in camModule.ino: the camera re-encodes or refuses anything larger.
uint8_t* liveJpg         = nullptr;  // latest frame; shared with the MQTT task through vision::acquire()
size_t liveLen           = 0;
bool cameraHealthy       = false;

// --- AUTOMATIC FRAME CAPTURE ---
// A frame takes 1-3 s on the 115200-baud UART. loop() reads it a chunk per pass, so the ultrasonic
// check (which turns the pump off when the bottle is removed) keeps running during the transfer.
CamFrameReader camReader;
bool camCapturing          = false;  // a frame is arriving on Serial2; nothing else may use Serial2
bool camWanted             = false;  // capture as soon as possible (bottle arrival, /analyze)
bool liveValid             = false;  // liveJpg holds a complete frame
unsigned long camStartMs   = 0;
unsigned long lastCamDoneMs = 0;
unsigned long lastSubmitMs = 0;
unsigned long submittedCaptureMs = 0;   // start of wantedId, even while the next JPEG is arriving
bool samplePending = false;
unsigned long frameCount   = 0;      // frames requested since boot, for the Serial Monitor
const char* camWantedWhy   = "";     // why camWanted was set
const char* camWhy         = "";     // why the frame in progress was taken

FillGuard fillGuard;
uint32_t capturingGeneration = 0;
void handleVerdict();
void serviceFillGuard();

// =========================================================================
// 3. HARDWARE HELPERS
// =========================================================================
void IRAM_ATTR handleFlowInterrupt() {
  totalFlowPulses++;
}

void setPump(bool turnOn) {
  bool changed = pumpRunning != turnOn;
  pumpRunning = turnOn;
  if (RELAY_ACTIVE_LOW) {
    digitalWrite(RELAY_PIN, turnOn ? LOW : HIGH);
  } else {
    digitalWrite(RELAY_PIN, turnOn ? HIGH : LOW);
  }

  if (changed) Serial.printf("[PUMP] %s | bottle #%lu | latch=%s\n",
                             turnOn ? "ON" : "OFF", bottleCount, bottleFullLatch ? "LOCKED" : "clear");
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

void sendJpeg(const uint8_t* buf, size_t len) {
  server.sendHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  server.send_P(200, "image/jpeg", (const char*)buf, len);
}

#define VLOG(...) do { if (vision::logging.load()) Serial.printf(__VA_ARGS__); } while (0)

// The TLS handshake to AWS needs roughly 45 KB free, including one block of at least ~17 KB.
void logHeap(const char* when) {
  VLOG("[VISION] Memory %s: %u KB free, largest block %u KB\n", when,
       (unsigned)(ESP.getFreeHeap() / 1024), (unsigned)(ESP.getMaxAllocHeap() / 1024));
}

// Starts reading one frame into liveJpg. Returns false if a capture is running or the MQTT task
// is still uploading the previous frame from liveJpg.
bool startCapture(const char* why) {
  if (camCapturing || !liveJpg || !vision::acquire()) return false;
  liveValid = false;
  while (Serial2.available()) Serial2.read();
  camReader.begin(liveJpg, MAX_JPG);
  camStartMs = millis();
  Serial2.write('C');
  camCapturing = true;
  camWhy = why;
  capturingGeneration = fillGuard.generation();
  frameCount++;
  return true;
}

// `error` is null when the frame arrived complete.
void finishCapture(const char* error) {
  handleVerdict();  // consume the previous reply before submit() replaces it with pending
  unsigned long tookMs = millis() - camStartMs;
  camCapturing = false;
  lastCamDoneMs = millis();
  cameraHealthy = !error;
  cloudFaultIf("CAM_FAULT", error != nullptr, 5);
  if (error) {
    Serial.printf("[VISION] Frame #%lu (%s) FAILED after %lu ms: %s\n", frameCount, camWhy, tookMs, error);
    vision::release();
    return;
  }
  liveLen = camReader.length();
  liveValid = true;
  if (vision::online.load()) {
    handleVerdict();  // consume any reply before replacing wantedId
    if (samplePending) {
      bool expired = millis() - lastSubmitMs >= VISION_VERDICT_WAIT_MS;
      latency::report(vision::wantedId, expired ? "timeout" : "superseded", false);
    }
    submittedCaptureMs = camStartMs;
    samplePending = true;
    vision::submit(liveLen);  // the MQTT task publishes liveJpg, then frees it
    lastSubmitMs = millis();
    fillGuard.submitted(vision::wantedId.c_str(), capturingGeneration, camStartMs);
    VLOG("[VISION] Frame #%lu (%s): %u B from camera in %lu ms -> uploading as %s\n",
         frameCount, camWhy, (unsigned)liveLen, tookMs, vision::wantedId.c_str());
  } else {
    vision::release();
    VLOG("[VISION] Frame #%lu (%s): %u B from camera in %lu ms. AWS not connected, so it stays on the board.\n",
         frameCount, camWhy, (unsigned)liveLen, tookMs);
  }
}

// Called every loop(): takes whatever bytes have arrived and never waits for more.
void pollCapture() {
  if (!camCapturing) return;
  uint8_t chunk[256];
  CamFrameReader::Result result = CamFrameReader::BUSY;
  while (result == CamFrameReader::BUSY) {
    size_t avail = Serial2.available();
    if (avail == 0) break;
    size_t n = Serial2.read(chunk, avail < sizeof chunk ? avail : sizeof chunk);
    result = camReader.feed(chunk, n);
  }
  if (result == CamFrameReader::DONE) return finishCapture(nullptr);
  if (result == CamFrameReader::FAILED) return finishCapture(camReader.error());

  static char timeout[96];
  unsigned long age = millis() - camStartMs;
  if (!camReader.started() && age > CAM_MARKER_TIMEOUT_MS) {
    snprintf(timeout, sizeof timeout, "no reply from the camera in %lu ms (check its power and the TX/RX wires)",
             CAM_MARKER_TIMEOUT_MS);
    finishCapture(timeout);
  } else if (age > CAM_FRAME_TIMEOUT_MS) {
    snprintf(timeout, sizeof timeout, "frame cut off: got %u of %u B in %lu ms",
             (unsigned)camReader.received(), (unsigned)camReader.length(), CAM_FRAME_TIMEOUT_MS);
    finishCapture(timeout);
  }
}

// Prints AWS connection changes.
void logVision() {
  static bool wasOnline = false;
  bool online = vision::online.load();
  static unsigned long lastWaitLog = 0;
  if (online != wasOnline) {
    wasOnline = online;
    if (online) Serial.println("[VISION] AWS IoT connected. Frames will upload.");
    else Serial.println("[VISION] AWS IoT disconnected. Fresh permission will expire; filling will lock off.");
    logHeap(online ? "after connecting" : "after disconnecting");
    lastWaitLog = millis();
  } else if (!online && millis() - lastWaitLog >= 30000) {
    lastWaitLog = millis();
    VLOG("[VISION] Still not connected to AWS IoT (Wi-Fi %s).\n",
         WiFi.status() == WL_CONNECTED ? "up" : "down");
    logHeap("now");
  }

}

// Runs regardless of the logging switch. Only a matching, current-bottle frame may control filling.
void handleVerdict() {
  static uint32_t seenSeq = 0;
  const String& json = vision::currentVerdict();
  if (vision::verdictSeq == seenSeq) return;
  seenSeq = vision::verdictSeq;
  VerdictInfo v{};
  if (!parseVerdict(json.c_str(), v)) {
    Serial.println("[VISION] Malformed verdict ignored; it cannot renew fill permission.");
    return;
  }
  if (!strcmp(v.status, "pending") || !strcmp(v.status, "waiting_for_frame")) return;
  if (samplePending) {
    samplePending = false;
    bool received = strcmp(v.status, "upload_unconfirmed") != 0;
    const char* outcome = received ? (!strcmp(v.status, "ok") ? "ok" : "error") : "upload_unconfirmed";
    latency::report(String(v.frameId), outcome, received, vision::verdictReceivedMs - submittedCaptureMs);
  }
  VLOG("[VISION] frame=%s status=%s state=%s decision=%s\n", v.frameId, v.status, v.state, v.decision);
  if (VISION_AUTO_STOP) {
    if (fillGuard.accept(v, millis(), VISION_CONTROL_TIMEOUT_MS)) {
      Serial.printf("[AI CONTROL] frame=%s status=%s state=%s decision=%s -> %s\n",
                    v.frameId, v.status, v.state, v.decision,
                    fillGuard.permitted() ? "FILL PERMITTED" : "LOCKED OFF until bottle removed");
    } else {
      VLOG("[AI CONTROL] Reply ignored: no matching active frame, or bottle already locked.\n");
    }
    serviceFillGuard();
  }
}

void serviceFillGuard() {
  if (!VISION_AUTO_STOP || !obstaclePresent) return;
  if (bottleFullLatch) fillGuard.stop();  // manual and volume/time stops cannot be undone by a reply
  bool wasLocked = fillGuard.locked();
  if (fillGuard.expire(millis(), VISION_CONTROL_TIMEOUT_MS)) {
    if (!wasLocked) Serial.printf("[AI CONTROL] No fresh permission within %lu ms -> LOCKED OFF.\n",
                                 (unsigned long)VISION_CONTROL_TIMEOUT_MS);
    if (!bottleFullLatch) Serial.println("[VISION] Stop/error/timeout -> pump locked until bottle removed.");
    bottleFullLatch = true;
  }
  bool run = rawInZone && !bottleFullLatch && fillGuard.permitted();
  if (pumpRunning != run) setPump(run);
}

// For code that talks to the camera directly (Serial Monitor commands): finish the frame first.
void waitCaptureIdle() {
  // This diagnostic path blocks sensor polling: keep filling off until a new bottle.
  if (VISION_AUTO_STOP && obstaclePresent) {
    Serial.println("[AI CONTROL] Camera diagnostic blocks polling -> locking fill OFF.");
    fillGuard.stop(); serviceFillGuard();
  }
  while (camCapturing) {
    pollCapture();
    delay(1);
  }
}

// Decides when the next frame goes up. During a fill, frames go back to back, each one after the
// previous verdict (VisionMqtt keeps only the newest frame's verdict, so overlapping would drop them).
void scheduleCapture(unsigned long now) {
  if (camCapturing) return;
  bool due = false;
  const char* why = "";
  if (camWanted) {
    due = true;
    why = camWantedWhy;
  } else if (!vision::online.load()) {
    due = false;
  } else if (obstaclePresent && cameraHealthy) {
    bool waiting = vision::awaitingVerdict();
    due = !waiting || now - lastSubmitMs >= VISION_VERDICT_WAIT_MS;
    why = waiting ? "filling, verdict timed out" : "filling";
  } else {
    due = now - lastCamDoneMs >= VISION_IDLE_INTERVAL_MS;
    why = "idle timer";
  }
  if (due && startCapture(why)) camWanted = false;
}

void requestFrame(const char* why) {
  camWanted = true;
  camWantedWhy = why;
}

// =========================================================================
// 4. WEB DASHBOARD & AI CONTROL ENDPOINTS
// =========================================================================
void handleRoot() {
  String statusText    = obstaclePresent ? (bottleFullLatch ? "FILL STOPPED (Locked)" : pumpRunning ? "BOTTLE PRESENT (Filling)" : "WAITING FOR AI") : "CLEAR (Standby)";
  String pumpText      = pumpRunning ? "<span style='color:#00ff88;'>RUNNING</span>" : "<span style='color:#dc3545;'>OFF</span>";
  String camStatusText = cameraHealthy ? "<span style='color:#28a745;'>ONLINE</span>" : "<span style='color:#dc3545;'>OFFLINE</span>";
  String awsStatusText = vision::online.load() ? "<span style='color:#28a745;'>CONNECTED</span>" : "<span style='color:#ffc107;'>BUFFERING (" + String(cloudBuffered()) + ")</span>";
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
                "<h3>Latest Camera Frame</h3>";

  if (!liveValid) {
    html += "<p style='color:#888;'>No photo captured yet.</p>";
  } else {
    html += "<img src='/live.jpg?t=" + String(millis()) + "'><br>";
  }

  html += "<button onclick=\"location.reload()\">Refresh</button>"
          "<button onclick=\"fetch('/analyze',{method:'POST'}).then(r=>r.text()).then(t=>document.getElementById('result').textContent=t)\">Analyze fresh frame</button>"
          "<button onclick=\"fetch('/verdict').then(r=>r.text()).then(t=>document.getElementById('result').textContent=t)\">Show verdict</button><pre id='result'></pre>"
          "<button style='background:#dc3545;' onclick=\"fetch('/pump/stop').then(()=>location.reload())\">STOP Pump</button>"
          "<button style='background:#444;' onclick=\"location.href='/reset_flow'\">Reset mL</button>"
          "<button style='background:#28a745;' onclick=\"location.href='/tare'\">Tare Scale</button>"
          "</body></html>";
  server.send(200, "text/html", html);
}

// The most recent frame the station captured (and uploaded). It never starts a capture of its own.
// /latest.jpg is the same frame: the board keeps only one.
void handleLiveJpg() {
  if (camCapturing && VISION_AUTO_STOP && obstaclePresent) {
    server.send(503, "text/plain", "Frame updating; retry shortly");
    return;  // never block the fill checks waiting for a dashboard image
  }
  if (camCapturing) waitCaptureIdle();  // liveJpg is half-written until the frame completes
  if (!liveValid) {
    server.send(503, "text/plain", "No camera frame yet");
    return;
  }
  sendJpeg(liveJpg, liveLen);
}

// Asks for a frame now instead of at the next scheduled time. Read the result from /verdict.
void handleAnalyze() {
  requestFrame("/analyze request");
  server.send(202, "application/json", "{\"status\":\"capture_queued\"}");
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
  // The default 256-byte receive buffer fills in ~22 ms at 115200 baud; loop() can be busy longer
  // (HX711, DHT, web page) while a frame is arriving, so give it room. Must come before begin().
  Serial2.setRxBufferSize(8192);  // ~700 ms of camera data; cloudLoop() can wait ~0.3 s for an AWS ack
  Serial2.begin(115200, SERIAL_8N1, CAM_RX_PIN, CAM_TX_PIN);
  Serial2.setTimeout(3000); // Increased timeout for heavier VGA transfers

  liveJpg = (uint8_t*)malloc(MAX_JPG);
  if (!liveJpg) Serial.println("[VISION] ERROR: no memory for the camera frame buffer.");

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
  CloudConfig cloudConfig;
  cloudConfig.aws.thingName = "AWS01";
  cloudConfig.aws.wifiSsid = WIFI_SSID;
  cloudConfig.aws.wifiPassword = WIFI_PASSWORD;
  cloudConfig.aws.endpoint = AWS_IOT_ENDPOINT;
  cloudConfig.aws.rootCa = AWS_CERT_CA;
  cloudConfig.aws.deviceCert = AWS_CERT_CRT;
  cloudConfig.aws.privateKey = AWS_CERT_PRIVATE;
  cloudConfig.nodeSampleMs = CLOUD_NODE_SAMPLE_MS;
  cloudConfig.heartbeatMs = CLOUD_HEARTBEAT_MS;
  cloudBegin(cloudConfig);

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
  vision::logging.store(VISION_LOG);
  vision::begin(liveJpg);
  latency::begin();
  Serial.printf("[VISION] Auto upload: a frame every %lu s with no bottle, back to back while filling. "
                "Press V to hide or show these lines, A to upload a frame now.\n",
                (unsigned long)(VISION_IDLE_INTERVAL_MS / 1000));
  Serial.printf("[AI CONTROL] %s | permission timeout=%lu ms | optional time/volume cutoff=%s\n",
                VISION_AUTO_STOP ? "ENABLED" : "DISABLED (legacy sensor-only filling)",
                (unsigned long)VISION_CONTROL_TIMEOUT_MS, ENABLE_SAFETY_CUTOFF ? "ON" : "OFF");
  logHeap("after setup");
  server.on("/live.jpg", HTTP_GET, handleLiveJpg);
  server.on("/latest.jpg", HTTP_GET, handleLiveJpg);
  server.on("/analyze", HTTP_POST, handleAnalyze);
  server.on("/verdict", HTTP_GET, []() {
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "application/json", vision::currentVerdict());
  });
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
  serviceFillGuard();
  server.handleClient();
  vision::serviceCloud();  // cloudLoop(): AWS IoT connection, station telemetry, incoming verdicts

  unsigned long now = millis();

  // 0. Camera frames: print news, read what has arrived, then start the next frame when it is due.
  logVision();
  handleVerdict();
  serviceFillGuard();
  pollCapture();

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
          if (VISION_AUTO_STOP) fillGuard.stop();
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

    fillGuard.arrive(millis());
    if (VISION_AUTO_STOP) Serial.println("[AI CONTROL] Bottle arrived; pump OFF, waiting for keep_filling verdict.");
    if (!bottleFullLatch && !VISION_AUTO_STOP) {
      setPump(true);
      Serial.println("[PUMP] Started filling.");
    }

    requestFrame("bottle arrived");  // photograph the new bottle right away
  } else if (edge == CLOUD_BOTTLE_LEFT) {
    obstaclePresent = false;
    fillGuard.leave();
    setPump(false);
    bottleFullLatch = false;
    Serial.println("[ULTRASONIC] Bottle Removed -> PUMP OFF & LATCH RESET (AWS summary queued).");
  }

  serviceFillGuard();
  scheduleCapture(millis());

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
    if (key && strchr("pPdDrR12345", key)) {
      if (VISION_AUTO_STOP && obstaclePresent) {
        Serial.println("[AI CONTROL] Camera diagnostic requested -> locking fill OFF.");
        fillGuard.stop(); serviceFillGuard();
      }
      waitCaptureIdle();
    }  // these keys talk to the camera directly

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
      requestFrame("C key");
      Serial.println("[WROOM] Photo requested. The [VISION] Frame line shows the result.");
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
    else if (key == 'l' || key == 'L') {
      latency::printLatest();
    }
    else if (key == 'v' || key == 'V') {
      bool on = !vision::logging.load();
      vision::logging.store(on);
      Serial.printf("[VISION] Upload logs %s.\n", on ? "ON" : "OFF");
    }
    else if (key == 'a' || key == 'A') {
      requestFrame("A key");
      Serial.println("[VISION] Frame requested. It is taken as soon as the camera is free.");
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
      Serial.println(" A   : Capture + upload a frame now");
      Serial.println(" L   : Show latest capture-to-verdict latency");
      Serial.println(" V   : Vision upload logs on/off");
      Serial.println("====================\n");
    }
  }
}
