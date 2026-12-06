#pragma once

// Reads the camera board's reply to 'C' a chunk at a time, so loop() never waits on the UART.
// The reply is optional log text, then "JPG!" + a 4-byte little-endian length + the JPEG,
// or "ERR!" when the camera could not take or encode a frame. Plain C++ so it can be tested on a PC.
#include <stddef.h>
#include <stdint.h>
#include <string.h>

class CamFrameReader {
 public:
  enum Result : uint8_t { BUSY, DONE, FAILED };

  void begin(uint8_t *dest, size_t capacity) {
    dest_ = dest;
    capacity_ = capacity;
    state_ = MARKER;
    jpg_ = err_ = lengthBytes_ = 0;
    length_ = got_ = 0;
  }

  // Consumes up to n bytes. Bytes after the end of the frame are ignored.
  Result feed(const uint8_t *data, size_t n) {
    for (size_t i = 0; i < n && state_ != END && state_ != ERROR; i++) {
      if (state_ == MARKER) {
        if (step(jpg_, "JPG!", data[i])) state_ = LENGTH;
        else if (step(err_, "ERR!", data[i])) state_ = ERROR;
      } else if (state_ == LENGTH) {
        length_ |= (size_t)data[i] << (8 * lengthBytes_);
        if (++lengthBytes_ == 4) state_ = (length_ == 0 || length_ > capacity_) ? ERROR : BODY;
      } else {
        size_t take = n - i < length_ - got_ ? n - i : length_ - got_;
        memcpy(dest_ + got_, data + i, take);
        got_ += take;
        i += take - 1;
        if (got_ == length_) state_ = END;
      }
    }
    return state_ == END ? DONE : state_ == ERROR ? FAILED : BUSY;
  }

  bool started() const { return state_ != MARKER; }  // the "JPG!" marker has arrived
  size_t length() const { return length_; }

 private:
  enum State : uint8_t { MARKER, LENGTH, BODY, END, ERROR };

  // Neither marker repeats its first letter, so a mismatch only needs to check for a fresh start.
  static bool step(uint8_t &matched, const char *marker, uint8_t c) {
    matched = c == (uint8_t)marker[matched] ? matched + 1 : c == (uint8_t)marker[0] ? 1 : 0;
    if (matched < 4) return false;
    matched = 0;
    return true;
  }

  uint8_t *dest_ = nullptr;
  size_t capacity_ = 0, length_ = 0, got_ = 0;
  State state_ = MARKER;
  uint8_t jpg_ = 0, err_ = 0, lengthBytes_ = 0;
};
