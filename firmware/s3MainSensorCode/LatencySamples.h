#pragma once

#ifdef LATENCY_API_URL
#include <HTTPClient.h>
#endif

namespace latency {
#ifdef LATENCY_API_URL
struct Sample { char json[128]; };
static QueueHandle_t samples;

static void postSamples(void *) {
  Sample sample;
  for (;;) {
    xQueueReceive(samples, &sample, portMAX_DELAY);
    WiFiClient client;
    HTTPClient http;
    int code = -1;
    if (http.begin(client, LATENCY_API_URL)) {
      http.setConnectTimeout(1000);
      http.setTimeout(1000);
      http.addHeader("Content-Type", "application/json");
      code = http.POST(String(sample.json));
      http.end();
    }
    if (code != 201) Serial.printf("[LATENCY] POST failed (%d): %s\n", code, sample.json);
  }
}
#endif

static void begin() {
#ifdef LATENCY_API_URL
  samples = xQueueCreate(8, sizeof(Sample));
  if (samples && xTaskCreate(postSamples, "latency-post", 4096, nullptr, 1, nullptr) != pdPASS) {
    vQueueDelete(samples);
    samples = nullptr;
  }
  if (!samples) Serial.println("[LATENCY] HTTP worker unavailable");
#endif
}

// Accessed only by the main loop, including its Serial Monitor command handler.
static char latestLine[128];

static void printLatest() {
  if (latestLine[0]) Serial.println(latestLine);
  else Serial.println("[VISION] No latency sample yet. Send A to request a frame.");
}

static void report(const String &id, const char *status, bool timed, unsigned long elapsed = 0) {
  char ms[16] = "null";
  if (timed) snprintf(ms, sizeof ms, "%lu", elapsed);
  snprintf(latestLine, sizeof latestLine, "[VISION] frame=%s status=%s capture_to_verdict_ms=%s",
           id.c_str(), status, ms);
  if (vision::logging.load()) printLatest();
#ifdef LATENCY_API_URL
  Sample sample{};
  snprintf(sample.json, sizeof sample.json,
           "{\"frame_id\":\"%s\",\"status\":\"%s\",\"capture_to_verdict_ms\":%s}", id.c_str(), status, ms);
  if (samples && xQueueSend(samples, &sample, 0) != pdTRUE)
    Serial.printf("[LATENCY] Queue full, skipped POST for %s\n", id.c_str());
#endif
}
}  // namespace latency
