#pragma once

#include <Arduino.h>

// Station settings: edit this tab in Arduino IDE, then upload the sketch.
// Keep Wi-Fi passwords and AWS certificates in secrets.h.

// CLOUD TELEMETRY (milliseconds)
constexpr unsigned long CLOUD_NODE_SAMPLE_MS = 10000UL;  // node-01: every 10 seconds
constexpr unsigned long CLOUD_HEARTBEAT_MS = 10000UL;    // gateway heartbeat: every 10 seconds

// =========================================================================
// 1. PIN DEFINITIONS (ESP32-WROOM)
// =========================================================================
#define DHTPIN 4                      // DHT11 / HW-507 Data
#ifndef DHTTYPE
#define DHTTYPE DHT11
#endif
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
const float CAL_FACTOR_GRAMS           = 420.0;  // Load cell calibration factor

// The station uploads camera frames to AWS on its own (MQTT -> SageMaker -> verdict).
// Defaults can still be overridden by a #define in secrets.h or compiler flags.
#ifndef VISION_IDLE_INTERVAL_MS
#define VISION_IDLE_INTERVAL_MS 10000UL  // no bottle: one frame every 10 s keeps the public live.jpg fresh
#endif
#ifndef VISION_VERDICT_WAIT_MS
#define VISION_VERDICT_WAIT_MS 5000UL    // during a fill: next frame when the verdict arrives, or after this
#endif
#ifndef VISION_LOG
#define VISION_LOG 1                     // 1 = print [VISION] lines on the Serial Monitor (toggle with 'V')
#endif
#ifndef VISION_AUTO_STOP
#define VISION_AUTO_STOP 1               // 1 = require fresh cloud permission to fill; 0 = legacy sensor-only mode
#endif
#ifndef VISION_CONTROL_TIMEOUT_MS
#define VISION_CONTROL_TIMEOUT_MS 15000UL  // arrival/capture to verdict deadline, including UART + cloud
#endif
static_assert(VISION_CONTROL_TIMEOUT_MS > 0 && VISION_CONTROL_TIMEOUT_MS < 0x80000000UL,
              "Vision control timeout must be positive and below half the millis range");
const unsigned long CAM_MARKER_TIMEOUT_MS = 4000;   // camera must start its reply within this
const unsigned long CAM_FRAME_TIMEOUT_MS  = 12000;  // whole frame; 65 KB takes ~5.6 s at 115200 baud

// CAMERA BUFFER: must match MAX_JPEG_BYTES in camModule.ino.
// This WROOM has no PSRAM; leave enough heap for Wi-Fi and AWS TLS.
const size_t MAX_JPG = 40000;
