#pragma once
#include <stdint.h>
#include <string.h>
#include "VerdictParser.h"

// One bottle's permission to fill. Time is uint32_t to match ESP32 millis() across rollover.
class FillGuard {
 public:
  void arrive(uint32_t now) {
    ++generation_;
    active_ = true;
    locked_ = permitted_ = false;
    freshAt_ = now;
    frame_[0] = '\0';
  }
  void leave() { active_ = permitted_ = false; frame_[0] = '\0'; }
  void stop() { locked_ = true; permitted_ = false; }
  uint32_t generation() const { return active_ ? generation_ : 0; }
  bool permitted() const { return active_ && permitted_ && !locked_; }
  bool locked() const { return locked_; }
  bool expire(uint32_t now, uint32_t timeout) {
    if (active_ && !locked_ && uint32_t(now - freshAt_) >= timeout) stop();
    return active_ && locked_;
  }
  void submitted(const char* id, uint32_t generation, uint32_t capturedAt) {
    // Frames begun in an empty bay or before this bottle arrived cannot authorize it.
    frame_[0] = '\0';
    if (!active_ || generation != generation_ || !generation || strlen(id) >= sizeof frame_) return;
    strcpy(frame_, id);
    capturedAt_ = capturedAt;
  }
  bool accept(const VerdictInfo& v, uint32_t now, uint32_t timeout) {
    expire(now, timeout);
    if (!active_ || locked_ || !frame_[0] || strcmp(v.frameId, frame_)) return false;
    frame_[0] = '\0';  // duplicates must never renew permission
    if (!strcmp(v.status, "ok") && !strcmp(v.decision, "keep_filling") &&
        uint32_t(now - capturedAt_) < timeout) {
      permitted_ = true;
      freshAt_ = capturedAt_;  // network delay must not extend the life of an old observation
    } else {
      stop();  // stop, unknown, errors, missing decisions and stale observations fail closed
    }
    return true;
  }
 private:
  uint32_t generation_ = 0, freshAt_ = 0, capturedAt_ = 0;
  bool active_ = false, locked_ = false, permitted_ = false;
  char frame_[36]{};
};
