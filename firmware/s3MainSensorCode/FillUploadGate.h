#pragma once
#include <stdint.h>

// Owned by loop(). An idle/previous bottle's capture cannot start a new fill.
class FillUploadGate {
 public:
  void begin() {
    if (++generation_ == 0) ++generation_;
    pending_ = true;
    upload_ = 0;
  }
  void cancel() { pending_ = false; upload_ = 0; }
  uint32_t captureGeneration() const { return pending_ ? generation_ : 0; }
  void submitted(uint32_t generation, uint32_t upload) {
    if (pending_ && generation && generation == generation_) upload_ = upload;
  }
  bool startIfUploaded(uint32_t successfulUpload, bool allowed) {
    if (!allowed) cancel();
    if (!pending_ || !upload_ || upload_ != successfulUpload) return false;
    cancel();
    return true;
  }

 private:
  uint32_t generation_ = 0;
  uint32_t upload_ = 0;
  bool pending_ = false;
};
