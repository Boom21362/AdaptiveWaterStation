#pragma once

// Camera frames to AWS IoT, sharing StationCloud's one MQTT connection.
//
// loop() owns the camera UART and runs StationCloud (cloudLoop: connect, reconnect, telemetry, and
// receiving verdicts) through serviceCloud(). A frame upload takes ~1 s, so it runs on its own task
// to keep the pump checks in loop() responsive. `mqttLock` lets only one task use the MQTT client at
// a time; while an upload holds it, loop() skips cloudLoop() for that pass instead of waiting.
#include "VerdictParser.h"
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/queue.h>
#include <freertos/task.h>

namespace vision {
constexpr char verdictTopic[] = "water/AWS01/verdict";
struct Reply { char json[1024]; unsigned long receivedMs; };
static QueueHandle_t replies;
static SemaphoreHandle_t freeBuffer;
static SemaphoreHandle_t mqttLock;
static TaskHandle_t task;
static uint8_t *buffer;
static size_t queuedLength;
static uint32_t uploadSequence;  // assigned by loop(); stable until freeBuffer is returned
static std::atomic<uint32_t> successfulUpload{0};  // publish completed successfully; not an AI verdict
static char uploadId[32];
static char awaiting[32];  // frame whose verdict we keep; guarded by mqttLock
static String wantedId, verdict = "{\"status\":\"waiting_for_frame\"}";
static unsigned long verdictReceivedMs;
static uint32_t verdictSeq;                 // bumps each time `verdict` changes (loop task only)
static std::atomic<bool> online{false};
static std::atomic<bool> logging{true};     // [VISION] lines on the Serial Monitor

static void onMessage(const char *topic, const char *payload, int size) {
  if (strcmp(topic, verdictTopic) || size < 2 || size >= (int)sizeof(Reply::json)) return;
  Reply r{};
  r.receivedMs = millis();
  memcpy(r.json, payload, size);  // MQTT payload is length-delimited, not necessarily NUL-terminated
  VerdictInfo info{};
  if (!awaiting[0] || !parseVerdict(r.json, info) || strcmp(info.frameId, awaiting)) return;
  xQueueOverwrite(replies, &r);
}

// Uploads one frame each time submit() wakes it. Connecting is StationCloud's job, not this task's.
static void network(void *) {
  for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    xSemaphoreTake(mqttLock, portMAX_DELAY);  // waits out a cloudLoop() pass, or a reconnect
    strlcpy(awaiting, uploadId, sizeof awaiting);
    char topic[80];
    snprintf(topic, sizeof topic, "water/AWS01/frames/%s", uploadId);
    unsigned long started = millis();
    bool sent = awsIotPublishBytes(topic, buffer, queuedLength);
    if (sent) successfulUpload.store(uploadSequence);
    xSemaphoreGive(mqttLock);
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

// Call in setup() after cloudBegin(). Verdicts arrive through StationCloud's connection.
static void begin(uint8_t *liveBuffer) {
  buffer = liveBuffer;
  freeBuffer = xSemaphoreCreateBinary();
  mqttLock = xSemaphoreCreateMutex();
  replies = xQueueCreate(1, sizeof(Reply));
  awsIotOnMessage(onMessage);
  awsIotSubscribe(verdictTopic);  // kept, and re-sent on every reconnect
  if (!freeBuffer || !mqttLock || !replies || !buffer) return;
  // Core 0, so it runs alongside loop() (core 1) and picks up the lock as soon as loop() frees it.
  if (xTaskCreatePinnedToCore(network, "vision-mqtt", 8192, nullptr, 1, &task, 0) == pdPASS)
    xSemaphoreGive(freeBuffer);
}

// Call every loop(): runs StationCloud's cloudLoop() unless a frame upload is using the connection.
static void serviceCloud() {
  if (mqttLock && xSemaphoreTake(mqttLock, 0) != pdTRUE) return;  // upload in progress: next pass
  cloudLoop();
  online.store(cloudConnected());
  if (mqttLock) xSemaphoreGive(mqttLock);
}

static bool acquire() { return task && xSemaphoreTake(freeBuffer, 0) == pdTRUE; }
static void release() { xSemaphoreGive(freeBuffer); }

// Caller holds the live buffer until submit transfers it to the publisher.
// Returns the sequence to match against successfulUpload in loop().
static uint32_t submit(size_t length) {
  if (++uploadSequence == 0) ++uploadSequence;  // zero means no upload
  snprintf(uploadId, sizeof uploadId, "%08lx%08lx%08lx", (unsigned long)esp_random(),
           (unsigned long)esp_random(), (unsigned long)esp_random());
  wantedId = uploadId;
  queuedLength = length;
  verdict = "{\"frame_id\":\"" + wantedId + "\",\"status\":\"pending\"}";
  verdictSeq++;
  xTaskNotifyGive(task);
  return uploadSequence;
}

static const String &currentVerdict() {
  Reply reply;
  if (replies && xQueueReceive(replies, &reply, 0) == pdTRUE && wantedId.length()) {
    VerdictInfo info{};
    if (parseVerdict(reply.json, info) && wantedId == info.frameId) {
      verdictReceivedMs = reply.receivedMs;
      verdict = reply.json;
      verdictSeq++;
    }
  }
  return verdict;
}

// True from submit() until the cloud's verdict (or an upload failure) for that frame arrives.
static bool awaitingVerdict() { return currentVerdict().indexOf("\"status\":\"pending\"") >= 0; }
}  // namespace vision
