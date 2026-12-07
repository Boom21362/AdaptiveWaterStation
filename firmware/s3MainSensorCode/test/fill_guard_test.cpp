#include "../FillGuard.h"
#include <cassert>
#include <cstdio>
#include <initializer_list>

static VerdictInfo verdict(const char* id, const char* decision, const char* status = "ok") {
  VerdictInfo v{};
  strcpy(v.frameId, id); strcpy(v.decision, decision); strcpy(v.status, status);
  return v;
}
int main() {
  FillGuard g;
  constexpr uint32_t timeout = 15000;
  g.arrive(100);
  assert(!g.permitted());
  const auto first = g.generation();
  g.submitted("idle", 0, 0);
  assert(!g.accept(verdict("idle", "keep_filling"), 200, timeout));
  g.submitted("first", first, 200);
  assert(!g.accept(verdict("other", "stop"), 300, timeout));
  assert(g.accept(verdict("first", "keep_filling"), 400, timeout));
  assert(g.permitted());
  assert(!g.accept(verdict("first", "keep_filling"), 10000, timeout));
  assert(!g.expire(15199, timeout));
  assert(g.expire(15200, timeout));  // capture age, not reply receipt or duplicate receipt
  assert(!g.permitted());
  g.submitted("late", first, 15201);
  assert(!g.accept(verdict("late", "keep_filling"), 15202, timeout));

  g.leave(); g.arrive(20000);
  g.submitted("previous", first, 20100);
  assert(!g.accept(verdict("previous", "keep_filling"), 20200, timeout));
  assert(!g.permitted());
  g.submitted("current", g.generation(), 20100);
  assert(g.accept(verdict("current", "stop"), 20200, timeout));
  assert(g.locked() && !g.permitted());  // stop before pump ever starts

  g.arrive(30000);
  g.submitted("start", g.generation(), 30100);
  assert(g.accept(verdict("start", "keep_filling"), 30200, timeout));
  g.submitted("renew", g.generation(), 40000);
  assert(g.accept(verdict("renew", "keep_filling"), 41000, timeout));
  assert(!g.expire(45100, timeout) && g.permitted());
  g.submitted("full", g.generation(), 45200);
  assert(g.accept(verdict("full", "stop"), 45300, timeout));
  assert(g.locked() && !g.permitted());  // stop during an active fill

  for (const auto* decision : {"unknown", "", "stop", "unexpected"}) {
    g.arrive(1); g.submitted("f", g.generation(), 2);
    assert(g.accept(verdict("f", decision), 3, timeout));
    assert(g.locked() && !g.permitted());
  }
  for (const auto* status : {"error", "upload_unconfirmed"}) {
    g.arrive(1); g.submitted("f", g.generation(), 2);
    assert(g.accept(verdict("f", "keep_filling", status), 3, timeout));
    assert(g.locked());
  }
  g.arrive(0); g.submitted("f", g.generation(), 1);
  assert(!g.accept(verdict("f", "keep_filling"), timeout, timeout));
  assert(g.locked());  // late first reply never starts the pump

  g.arrive(0); g.submitted("a", g.generation(), 1);
  g.accept(verdict("a", "keep_filling"), 2, timeout);
  g.submitted("b", g.generation(), 5000);
  g.submitted("c", g.generation(), 10000);
  assert(g.expire(15001, timeout));  // retries cannot extend the deadline

  g.arrive(0xfffffff0U);
  g.submitted("wrap", g.generation(), 0xfffffff5U);
  assert(g.accept(verdict("wrap", "keep_filling"), 5, timeout));
  assert(g.permitted());
  assert(g.expire(uint32_t(0xfffffff5U + timeout), timeout));

  g.arrive(0); g.submitted("manual", g.generation(), 1); g.stop();
  assert(!g.accept(verdict("manual", "keep_filling"), 2, timeout));
  g.leave();
  assert(!g.permitted() && g.generation() == 0);

  // A whitespace-formatted cloud envelope reaches control through the real parser.
  VerdictInfo parsed{};
  g.arrive(0); g.submitted("cloud", g.generation(), 1);
  assert(parseVerdict(R"({ "frame_id": "cloud", "status": "ok",
    "prediction": { "decision": "keep_filling", "state": "below_frame" } })", parsed));
  assert(g.accept(parsed, 2, timeout) && g.permitted());
  g.submitted("cloud-stop", g.generation(), 3);
  assert(parseVerdict(R"({"frame_id":"cloud-stop","status":"ok",
    "prediction":{"decision":"stop","state":"above_frame","water_y":null}})", parsed));
  assert(g.accept(parsed, 4, timeout) && !g.permitted() && g.locked());
  std::puts("fill guard checks passed");
}
