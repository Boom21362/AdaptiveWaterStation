#include "../FillUploadGate.h"
#include <cassert>
#include <cstdio>

int main() {
  FillUploadGate g;
  const auto idle = g.captureGeneration();
  g.begin();
  g.submitted(idle, 1);
  assert(!g.startIfUploaded(1, true));  // capture already running at arrival
  auto bottle = g.captureGeneration();
  g.submitted(bottle, 2);
  assert(!g.startIfUploaded(1, true));  // queued/in progress/failed upload
  assert(g.startIfUploaded(2, true));   // matching upload finished
  assert(!g.startIfUploaded(2, true));  // start only once

  g.begin();
  bottle = g.captureGeneration();
  g.submitted(bottle, 3);
  g.cancel();                         // manual stop or removal while uploading
  assert(!g.startIfUploaded(3, true));
  g.begin();
  g.submitted(bottle, 3);              // previous bottle's capture finishes late
  assert(!g.startIfUploaded(3, true));
  g.submitted(g.captureGeneration(), 4);
  assert(!g.startIfUploaded(4, false)); // wet tray/latch/removal blocks start
  assert(!g.startIfUploaded(4, true));  // clearing condition cannot restart it

  g.begin();
  bottle = g.captureGeneration();
  g.submitted(bottle, 5);
  assert(!g.startIfUploaded(4, true));  // failed publish leaves success unchanged
  g.submitted(bottle, 6);              // retry with a new captured frame
  assert(!g.startIfUploaded(5, true));
  assert(g.startIfUploaded(6, true));
  std::puts("fill_upload_gate_test passed");
}
