// PC test for VerdictParser. From the repo root:
//   g++ -std=c++17 -Wall -Wextra -Werror firmware/s3MainSensorCode/test/verdict_parser_test.cpp -o verdict_test && ./verdict_test
#include "../VerdictParser.h"

#include <cmath>
#include <cstdio>
#include <string>

static int failures = 0;
#define CHECK(cond)                                              \
  do {                                                           \
    if (!(cond)) {                                               \
      std::printf("FAIL line %d: %s\n", __LINE__, #cond);        \
      failures++;                                                \
    }                                                            \
  } while (0)

static bool near(float a, float b) { return std::fabs(a - b) < 1e-4f; }
static bool same(const char *a, const char *b) { return std::string(a) == b; }

static bool isEmpty(const VerdictInfo &v) {
  return !v.frameId[0] && !v.status[0] && !v.state[0] && !v.decision[0] && !v.error[0] && !v.hasWaterY &&
         v.waterY == 0.0f && !v.hasConfidence && v.confidence == 0.0f && v.frameWidth == 0 && v.frameHeight == 0;
}

// A non-empty struct, so each failure case also proves parseVerdict clears what was there.
static VerdictInfo dirty() {
  VerdictInfo v{};
  std::snprintf(v.status, sizeof v.status, "ok");
  std::snprintf(v.state, sizeof v.state, "visible");
  v.hasWaterY = v.hasConfidence = true;
  v.waterY = v.confidence = 1.0f;
  v.frameWidth = v.frameHeight = 7;
  return v;
}

// The worker's envelope (mqtt_worker.py, compact separators) around a given prediction object.
static std::string envelope(const std::string &prediction) {
  return "{\"frame_id\":\"33c1a63ebffe3578f308b3a3\",\"received_ms\":1796586431123,"
         "\"sha256\":\"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08\","
         "\"endpoint\":\"station-waternet-live\",\"source\":\"AWS01\",\"status\":\"ok\","
         "\"prediction\":" + prediction + "}";
}

int main() {
  VerdictInfo v;

  // Full "ok" envelope: visible water, stop, 640x480.
  {
    std::string json = envelope(
        "{\"state\":\"visible\",\"decision\":\"stop\",\"water_y\":196.88,"
        "\"state_scores\":{\"visible\":0.991234,\"below_frame\":0.008123,\"above_frame\":0.000512,\"unclear\":0.000131},"
        "\"frame_size\":[640,480],\"crop_px\":[0,0,640,480],"
        "\"checkpoint_sha256\":\"2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae\"}");
    v = dirty();
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(same(v.frameId, "33c1a63ebffe3578f308b3a3"));
    CHECK(same(v.status, "ok"));
    CHECK(same(v.state, "visible"));
    CHECK(same(v.decision, "stop"));
    CHECK(same(v.error, ""));
    CHECK(v.hasWaterY && near(v.waterY, 196.88f));
    CHECK(v.hasConfidence && near(v.confidence, 0.991234f));
    CHECK(v.frameWidth == 640 && v.frameHeight == 480);
  }

  // Same verdict at QVGA.
  {
    std::string json = envelope(
        "{\"state\":\"visible\",\"decision\":\"keep_filling\",\"water_y\":101.5,"
        "\"state_scores\":{\"visible\":0.87,\"below_frame\":0.1,\"above_frame\":0.02,\"unclear\":0.01},"
        "\"frame_size\":[320,240],\"crop_px\":[0,0,320,240],\"checkpoint_sha256\":\"x\"}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(same(v.decision, "keep_filling"));
    CHECK(v.hasWaterY && near(v.waterY, 101.5f));
    CHECK(v.hasConfidence && near(v.confidence, 0.87f));
    CHECK(v.frameWidth == 320 && v.frameHeight == 240);
  }

  // below_frame: no waterline, keep filling, confidence is below_frame's score (not visible's).
  {
    std::string json = envelope(
        "{\"state\":\"below_frame\",\"decision\":\"keep_filling\",\"water_y\":null,"
        "\"state_scores\":{\"visible\":0.000455,\"below_frame\":0.999463,\"above_frame\":0.00005,\"unclear\":0.000032},"
        "\"frame_size\":[640,480],\"crop_px\":[0,0,640,480],\"checkpoint_sha256\":\"x\"}");
    v = dirty();
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(same(v.state, "below_frame"));
    CHECK(same(v.decision, "keep_filling"));
    CHECK(!v.hasWaterY && v.waterY == 0.0f);
    CHECK(v.hasConfidence && near(v.confidence, 0.999463f));
    CHECK(v.frameHeight == 480);
  }

  // above_frame: stop with no waterline.
  {
    std::string json = envelope(
        "{\"state\":\"above_frame\",\"decision\":\"stop\",\"water_y\":null,"
        "\"state_scores\":{\"visible\":0.01,\"below_frame\":0.0001,\"above_frame\":0.9876,\"unclear\":0.0023},"
        "\"frame_size\":[640,480]}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(same(v.state, "above_frame"));
    CHECK(same(v.decision, "stop"));
    CHECK(!v.hasWaterY);
    CHECK(v.hasConfidence && near(v.confidence, 0.9876f));
  }

  // unclear: decision unknown.
  {
    std::string json = envelope(
        "{\"state\":\"unclear\",\"decision\":\"unknown\",\"water_y\":null,"
        "\"state_scores\":{\"visible\":0.2,\"below_frame\":0.2,\"above_frame\":0.1,\"unclear\":0.5},"
        "\"frame_size\":[640,480]}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(same(v.state, "unclear"));
    CHECK(same(v.decision, "unknown"));
    CHECK(!v.hasWaterY);
    CHECK(v.hasConfidence && near(v.confidence, 0.5f));
  }

  // Pretty-printed (whitespace after ':' and ',', newlines, tabs) and keys in another order:
  // state_scores and frame_size before state, prediction before status.
  {
    const char *json =
        " \n{\n  \"prediction\" : {\n    \"state_scores\" : { \"unclear\" : 0.000131 , \"visible\" : 0.991234 },\n"
        "    \"frame_size\" : [ 640 , 480 ],\n    \"water_y\" : 2.5e2,\n\t\"decision\":\t\"stop\",\n"
        "    \"state\" : \"visible\"\n  },\n  \"status\" : \"ok\",\n  \"frame_id\" : \"abc\"\n}\r\n ";
    CHECK(parseVerdict(json, v));
    CHECK(same(v.frameId, "abc"));
    CHECK(same(v.state, "visible"));
    CHECK(v.hasConfidence && near(v.confidence, 0.991234f));
    CHECK(v.hasWaterY && near(v.waterY, 250.0f));
    CHECK(v.frameWidth == 640 && v.frameHeight == 480);
  }

  // Short replies made by VisionMqtt itself, and a cloud error.
  CHECK(parseVerdict("{\"status\":\"waiting_for_frame\"}", v));
  CHECK(same(v.status, "waiting_for_frame") && same(v.frameId, "") && same(v.state, ""));
  CHECK(!v.hasWaterY && !v.hasConfidence && v.frameHeight == 0);

  v = dirty();
  CHECK(parseVerdict("{\"frame_id\":\"abc\",\"status\":\"pending\"}", v));
  CHECK(same(v.frameId, "abc") && same(v.status, "pending"));
  CHECK(same(v.state, "") && same(v.decision, "") && !v.hasWaterY && !v.hasConfidence);

  CHECK(parseVerdict("{\"frame_id\":\"abc\",\"status\":\"upload_unconfirmed\"}", v));
  CHECK(same(v.status, "upload_unconfirmed"));

  CHECK(parseVerdict("{\"frame_id\":\"abc\",\"status\":\"error\",\"error\":\"invalid_jpeg\"}", v));
  CHECK(same(v.status, "error") && same(v.error, "invalid_jpeg") && same(v.frameId, "abc"));
  CHECK(same(v.state, "") && same(v.decision, ""));

  // An error reply with "prediction":null.
  CHECK(parseVerdict("{\"frame_id\":\"abc\",\"status\":\"error\",\"error\":\"timeout\",\"prediction\":null}", v));
  CHECK(same(v.error, "timeout") && same(v.state, "") && !v.hasConfidence);

  // The keys only count in their own place.
  // "state":"visible" outside prediction is ignored, and a "visible" score outside state_scores is too.
  {
    const char *json =
        "{\"state\":\"visible\",\"visible\":0.5,\"status\":\"ok\",\"prediction\":{\"visible\":0.25,"
        "\"state\":\"below_frame\",\"state_scores\":{\"below_frame\":0.75,\"visible\":0.125}},\"decision\":\"stop\"}";
    CHECK(parseVerdict(json, v));
    CHECK(same(v.state, "below_frame"));
    CHECK(same(v.decision, ""));  // the top-level "decision" is not the model's
    CHECK(v.hasConfidence && near(v.confidence, 0.75f));
  }
  // A string value that contains key-like text, with escaped quotes.
  {
    const char *json =
        "{\"status\":\"error\",\"error\":\"saw \\\"state\\\":\\\"visible\\\"\",\"note\":\"\\\"visible\\\":0.99\"}";
    CHECK(parseVerdict(json, v));
    CHECK(same(v.error, "saw \"state\":\"visible\""));
    CHECK(same(v.state, "") && !v.hasConfidence);
  }
  // The predicted state has no score: no confidence. A null score is not a confidence either.
  {
    std::string json = envelope("{\"state\":\"unclear\",\"decision\":\"unknown\",\"state_scores\":{\"visible\":0.9}}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(same(v.state, "unclear") && !v.hasConfidence && v.confidence == 0.0f);
    json = envelope("{\"state\":\"visible\",\"state_scores\":{\"visible\":null}}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(!v.hasConfidence);
    json = envelope("{\"state_scores\":{\"visible\":0.9}}");  // no state at all
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(!v.hasConfidence);
  }
  // A score key that only starts like the state does not count.
  {
    std::string json = envelope("{\"state\":\"visible\",\"state_scores\":{\"visible_extra\":0.9,\"visibl\":0.8}}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(!v.hasConfidence);
  }

  // Odd field values: wrong types become empty, and a bad frame_size leaves 0 x 0.
  {
    std::string json = envelope(
        "{\"state\":7,\"decision\":null,\"water_y\":\"196\",\"frame_size\":[640],\"state_scores\":[1,2]}");
    v = dirty();
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(same(v.state, "") && same(v.decision, "") && !v.hasWaterY && !v.hasConfidence);
    CHECK(v.frameWidth == 0 && v.frameHeight == 0);
    for (const char *size : {"[640,480,3]", "[-640,480]", "[640.5,480]", "null", "[\"640\",\"480\"]", "[]"}) {
      json = envelope(std::string("{\"frame_size\":") + size + "}");
      CHECK(parseVerdict(json.c_str(), v));
      CHECK(v.frameWidth == 0 && v.frameHeight == 0);
    }
    json = envelope("{\"water_y\":-0.5e1,\"frame_size\":[640.0,480]}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(v.hasWaterY && near(v.waterY, -5.0f));
    CHECK(v.frameWidth == 640 && v.frameHeight == 480);
    json = envelope("{\"water_y\":1e999}");  // too large for a float
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(!v.hasWaterY);
  }

  // Long strings are cut to fit, never overflow.
  {
    std::string longId(100, 'a');
    std::string json = "{\"frame_id\":\"" + longId + "\",\"status\":\"" + std::string(50, 's') + "\"}";
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(std::string(v.frameId) == std::string(sizeof v.frameId - 1, 'a'));
    CHECK(std::string(v.status) == std::string(sizeof v.status - 1, 's'));
    json = envelope("{\"state\":\"" + std::string(40, 'v') + "\",\"state_scores\":{\"" + std::string(15, 'v') + "\":0.5}}");
    CHECK(parseVerdict(json.c_str(), v));
    CHECK(std::string(v.state).size() == sizeof v.state - 1);
    CHECK(!v.hasConfidence);  // the cut state must not match the score key that equals its first 15 chars
  }
  // Escapes decode; \u outside ASCII becomes '?'.
  CHECK(parseVerdict("{\"status\":\"o\\u006b\",\"error\":\"a\\/b\\u00e9\\n\"}", v));
  CHECK(same(v.status, "ok") && same(v.error, "a/b?\n"));
  // Unknown members of every type are skipped.
  CHECK(parseVerdict("{\"a\":[1,{\"b\":[true,false,null]},\"]\"],\"c\":{},\"d\":[],\"status\":\"ok\",\"e\":-0}", v));
  CHECK(same(v.status, "ok"));

  // Rejected: out is cleared and false comes back.
  const char *bad[] = {
      "",
      "   ",
      "null",
      "[]",
      "[{\"status\":\"ok\"}]",
      "\"status\"",
      "{}",
      "{\"status\":\"\"}",
      "{\"status\":null}",
      "{\"status\":5}",
      "{\"frame_id\":\"abc\"}",
      "{\"status\":\"ok\"",                                  // no closing brace
      "{\"frame_id\":\"abc\",\"status\":\"pend",             // cut inside a string
      "{\"status\":\"ok\",\"prediction\":{\"state\":\"vis",  // cut inside prediction
      "{\"status\":\"ok\",}",                                // trailing comma
      "{\"status\":\"ok\" \"x\":1}",                         // missing comma
      "{\"status\" \"ok\"}",                                 // missing colon
      "{status:\"ok\"}",                                     // unquoted key
      "{'status':'ok'}",
      "{\"status\":\"ok\"} trailing",
      "{\"status\":\"ok\"}{\"status\":\"ok\"}",
      "{\"status\":\"ok\",\"x\":01}",
      "{\"status\":\"ok\",\"x\":+1}",
      "{\"status\":\"ok\",\"x\":0x10}",
      "{\"status\":\"ok\",\"x\":1.}",
      "{\"status\":\"ok\",\"x\":.5}",
      "{\"status\":\"ok\",\"x\":1e}",
      "{\"status\":\"ok\",\"x\":NaN}",
      "{\"status\":\"ok\",\"x\":nul}",
      "{\"status\":\"ok\",\"x\":tru}",
      "{\"status\":\"ok\",\"x\":[1,]}",
      "{\"status\":\"ok\",\"x\":\"bad \\q escape\"}",
      "{\"status\":\"ok\",\"x\":\"\\u12\"}",
      "{\"status\":\"ok\",\"x\":\"raw\nnewline\"}",
      "{\"status\":\"ok\",\"x\":[[[[[[[[[[[[1]]]]]]]]]]]]}",  // nested deeper than the parser allows
  };
  for (const char *json : bad) {
    v = dirty();
    bool ok = parseVerdict(json, v);
    if (ok || !isEmpty(v)) std::printf("  rejected-case input: %s\n", json);
    CHECK(!ok);
    CHECK(isEmpty(v));
  }
  v = dirty();
  CHECK(!parseVerdict(nullptr, v));
  CHECK(isEmpty(v));

  // Every cut-off prefix of a real verdict is rejected without reading past its end.
  {
    std::string json = envelope(
        "{\"state\":\"visible\",\"decision\":\"stop\",\"water_y\":196.88,"
        "\"state_scores\":{\"visible\":0.991234,\"below_frame\":0.008123},\"frame_size\":[640,480]}");
    int accepted = 0;
    for (size_t n = 0; n < json.size(); n++) {
      std::string cut = json.substr(0, n);
      if (parseVerdict(cut.c_str(), v)) accepted++;
    }
    CHECK(accepted == 0);
    CHECK(parseVerdict(json.c_str(), v));
  }

  std::printf(failures ? "%d check(s) failed\n" : "all checks passed\n", failures);
  return failures ? 1 : 0;
}
