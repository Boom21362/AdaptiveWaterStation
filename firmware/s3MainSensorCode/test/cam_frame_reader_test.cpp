// PC test for CamFrameReader. From the repo root:
//   g++ -std=c++17 -Wall -Wextra -Werror firmware/s3MainSensorCode/test/cam_frame_reader_test.cpp -o cam_test && ./cam_test
#include "../CamFrameReader.h"

#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>

static int failures = 0;
#define CHECK(cond)                                              \
  do {                                                           \
    if (!(cond)) {                                               \
      std::printf("FAIL line %d: %s\n", __LINE__, #cond);        \
      failures++;                                                \
    }                                                            \
  } while (0)

static std::vector<uint8_t> frame(const std::vector<uint8_t> &jpeg, uint32_t length) {
  std::vector<uint8_t> out = {'J', 'P', 'G', '!'};
  for (int i = 0; i < 4; i++) out.push_back((uint8_t)(length >> (8 * i)));
  out.insert(out.end(), jpeg.begin(), jpeg.end());
  return out;
}

static std::vector<uint8_t> bytes(const std::string &s) { return {s.begin(), s.end()}; }

// Feeds the stream in chunks of the given sizes (cycled) and returns the final result.
static CamFrameReader::Result run(CamFrameReader &r, const std::vector<uint8_t> &stream,
                                  const std::vector<size_t> &chunks) {
  CamFrameReader::Result result = CamFrameReader::BUSY;
  for (size_t pos = 0, k = 0; pos < stream.size(); k++) {
    size_t n = std::min(chunks[k % chunks.size()], stream.size() - pos);
    result = r.feed(stream.data() + pos, n);
    pos += n;
  }
  return result;
}

int main() {
  std::vector<uint8_t> jpeg;
  for (int i = 0; i < 5000; i++) jpeg.push_back((uint8_t)(i * 37 + 11));
  // A JPEG body may itself contain the marker bytes.
  const char *inside = "JPG!ERR!";
  jpeg.insert(jpeg.begin() + 100, inside, inside + 8);

  std::vector<uint8_t> buf(65000);
  CamFrameReader r;

  // Log text, a stray 'J', then a frame, split into odd chunk sizes, with trailing bytes.
  for (auto chunks : std::vector<std::vector<size_t>>{{1}, {3, 7, 1}, {256}, {8192}, {2, 5000, 9}}) {
    std::vector<uint8_t> stream = bytes("Camera init: OK (0x0)\nPSRAM: no\nJJPG");
    std::vector<uint8_t> f = frame(jpeg, (uint32_t)jpeg.size());
    stream.insert(stream.end(), f.begin(), f.end());
    stream.push_back('x');
    r.begin(buf.data(), buf.size());
    CHECK(!r.started());
    CHECK(run(r, stream, chunks) == CamFrameReader::DONE);
    CHECK(r.started());
    CHECK(r.length() == jpeg.size());
    CHECK(std::equal(jpeg.begin(), jpeg.end(), buf.begin()));
  }

  // The camera's failure reply ends the capture at once.
  r.begin(buf.data(), buf.size());
  CHECK(run(r, bytes("noise ERR!"), {2}) == CamFrameReader::FAILED);
  CHECK(r.error() && std::string(r.error()) == "camera replied ERR!");

  // A cut-off frame stays BUSY; the sketch's timeout ends it.
  {
    std::vector<uint8_t> f = frame(jpeg, (uint32_t)jpeg.size());
    f.resize(f.size() - 10);
    r.begin(buf.data(), buf.size());
    CHECK(run(r, f, {64}) == CamFrameReader::BUSY);
    CHECK(r.started());
    CHECK(r.received() == jpeg.size() - 10);
    CHECK(r.error() == nullptr);
  }

  // Lengths of zero or larger than the buffer are rejected.
  r.begin(buf.data(), buf.size());
  CHECK(run(r, frame({}, 0), {4}) == CamFrameReader::FAILED);
  CHECK(r.error() && std::string(r.error()) == "camera sent an empty frame");
  r.begin(buf.data(), 4000);
  CHECK(run(r, frame(jpeg, (uint32_t)jpeg.size()), {100}) == CamFrameReader::FAILED);
  CHECK(r.error() && std::string(r.error()) == "frame larger than the buffer");
  r.begin(buf.data(), buf.size());
  CHECK(r.error() == nullptr);  // begin() clears the previous failure

  // Text with no marker never starts a frame.
  r.begin(buf.data(), buf.size());
  CHECK(run(r, bytes("PONG Camera resolution set to VGA."), {5}) == CamFrameReader::BUSY);
  CHECK(!r.started());

  std::printf(failures ? "%d check(s) failed\n" : "all checks passed\n", failures);
  return failures ? 1 : 0;
}
