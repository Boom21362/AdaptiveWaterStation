#pragma once

// This sketch shares its existing live JPEG buffer with one network task. The Arduino
// loop owns the camera UART. Only the network task uses the MQTT client after setup.
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/queue.h>
#include <freertos/task.h>

namespace vision {
constexpr char verdictTopic[] = "water/AWS01/verdict";
struct Reply { char json[1024]; };
static QueueHandle_t replies;
static SemaphoreHandle_t freeBuffer;
static TaskHandle_t task;
static uint8_t *buffer;
static size_t queuedLength;
static char uploadId[32];
static char awaiting[32];  // accessed only by the network task
static String wantedId, verdict = "{\"status\":\"waiting_for_frame\"}";
static uint32_t verdictSeq;                 // bumps each time `verdict` changes (loop task only)
static std::atomic<bool> online{false};
static std::atomic<bool> logging{true};     // [VISION] lines on the Serial Monitor

static void onMessage(const char *topic, const char *payload, int size) {
  if (strcmp(topic, verdictTopic) || size < 2 || size >= (int)sizeof(Reply::json)) return;
  char key[64];
  snprintf(key, sizeof key, "\"frame_id\":\"%s\"", awaiting);
  if (!awaiting[0] || !strstr(payload, key)) return;
  Reply r{};
  memcpy(r.json, payload, size);
  xQueueOverwrite(replies, &r);
}

static void network(void *) {
  awsIotOnMessage(onMessage);
  awsIotSubscribe(verdictTopic);
  uint32_t lastBegin = millis();
  for (;;) {
    if (!awsIotStarted()) {
      // setup()'s cloudBegin already started Wi-Fi with auto-reconnect. Starting it again while it is
      // still connecting only fails with "wifi:sta is connecting, cannot set config", so wait for it,
      // restarting Wi-Fi at most once a minute in case its own retries have stopped.
      if (WiFi.status() == WL_CONNECTED || WiFi.getMode() == WIFI_MODE_NULL || millis() - lastBegin > 60000) {
        lastBegin = millis();
        awsIotBegin("AWS01", WIFI_SSID, WIFI_PASSWORD, AWS_IOT_ENDPOINT,
                    AWS_CERT_CA, AWS_CERT_CRT, AWS_CERT_PRIVATE);
      }
      if (!awsIotStarted()) vTaskDelay(pdMS_TO_TICKS(5000));
    }
    awsIotLoop();
    online.store(awsIotConnected());
    if (!ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(30))) continue;
    strlcpy(awaiting, uploadId, sizeof awaiting);
    char topic[80];
    snprintf(topic, sizeof topic, "water/AWS01/frames/%s", uploadId);
    unsigned long started = millis();
    bool sent = awsIotPublishBytes(topic, buffer, queuedLength);
    if (logging.load()) {
      if (sent)
        Serial.printf("[VISION] Sent frame %s to AWS (%u B in %lu ms). Waiting for the verdict...\n",
                      uploadId, (unsigned)queuedLength, millis() - started);
      else
        Serial.printf("[VISION] Upload of frame %s FAILED (MQTT not connected or publish refused).\n", uploadId);
    }
    if (!sent) {
      Reply r{};
      snprintf(r.json, sizeof r.json, "{\"frame_id\":\"%s\",\"status\":\"upload_unconfirmed\"}", uploadId);
      xQueueOverwrite(replies, &r);
    }
    xSemaphoreGive(freeBuffer);
  }
}

static void begin(uint8_t *liveBuffer) {
  buffer = liveBuffer;
  freeBuffer = xSemaphoreCreateBinary();
  replies = xQueueCreate(1, sizeof(Reply));
  if (!freeBuffer || !replies || !buffer) return;
  if (xTaskCreate(network, "vision-mqtt", 8192, nullptr, 1, &task) == pdPASS)
    xSemaphoreGive(freeBuffer);
}

static bool acquire() { return task && xSemaphoreTake(freeBuffer, 0) == pdTRUE; }
static void release() { xSemaphoreGive(freeBuffer); }

// Caller holds the live buffer until submit transfers it to the publisher.
static void submit(size_t length) {
  snprintf(uploadId, sizeof uploadId, "%08lx%08lx%08lx", (unsigned long)esp_random(),
           (unsigned long)esp_random(), (unsigned long)esp_random());
  wantedId = uploadId;
  queuedLength = length;
  verdict = "{\"frame_id\":\"" + wantedId + "\",\"status\":\"pending\"}";
  verdictSeq++;
  xTaskNotifyGive(task);
}

static const String &currentVerdict() {
  Reply reply;
  if (replies && xQueueReceive(replies, &reply, 0) == pdTRUE && wantedId.length()) {
    const String id = "\"frame_id\":\"" + wantedId + "\"";
    if (strstr(reply.json, id.c_str())) {
      verdict = reply.json;
      verdictSeq++;
    }
  }
  return verdict;
}

// True from submit() until the cloud's verdict (or an upload failure) for that frame arrives.
static bool awaitingVerdict() { return currentVerdict().indexOf("\"status\":\"pending\"") >= 0; }
}  // namespace vision
