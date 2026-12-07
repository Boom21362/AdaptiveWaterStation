#pragma once

// Reads the cloud's CameraNet verdict (water/AWS01/verdict, also served by /verdict) into a struct.
// Plain C++17 with no Arduino calls and no heap, so it can be tested on a PC.
//
//   {"frame_id":"33c1...","status":"ok","prediction":{"state":"visible","decision":"stop",
//    "water_y":196.88,"state_scores":{"visible":0.99,"below_frame":0.008,...},"frame_size":[640,480],...},...}
//
// Also the short replies: {"status":"waiting_for_frame"}, {"frame_id":"...","status":"pending"},
// {"frame_id":"...","status":"upload_unconfirmed"}, {"frame_id":"...","status":"error","error":"invalid_jpeg"}.
//
// The whole document is parsed as JSON, so a key only counts where it belongs: "state" and
// "decision" are read inside "prediction" only, and the confidence is the entry in
// "prediction"."state_scores" whose key equals the predicted state, whatever order the keys come in.
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

struct VerdictInfo {
  char frameId[36];   // "" when absent
  char status[24];    // "ok", "pending", "waiting_for_frame", "upload_unconfirmed", "error", ...
  char state[16];     // "visible", "below_frame", "above_frame", "unclear"; "" when absent
  char decision[16];  // "stop", "keep_filling", "unknown"; "" when absent
  char error[32];     // cloud error code when status is "error"; "" when absent
  bool hasWaterY;     // false when water_y is null, absent or not a number
  float waterY;       // waterline row in pixels from the top of the frame
  bool hasConfidence; // false when state_scores has no number for the predicted state
  float confidence;   // state_scores[state], 0.0..1.0
  int frameWidth;     // from "frame_size":[w,h]; 0 when absent or malformed
  int frameHeight;
};

namespace verdict_json {

constexpr int kMaxDepth = 8;  // the verdict nests 3 deep; deeper input is rejected, which bounds the stack

inline bool isDigit(char c) { return c >= '0' && c <= '9'; }

inline const char *skipSpace(const char *p) {
  while (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r') ++p;
  return p;
}

inline int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// Reads the string whose opening quote is at p. Copies what fits into dest (if given), always
// NUL-terminated, and sets *cut when it did not all fit. Escapes are decoded; \u escapes outside
// ASCII (and \u0000) become '?'. Returns the position after the closing quote, or null if malformed.
inline const char *readString(const char *p, char *dest, size_t cap, bool *cut) {
  if (*p != '"') return nullptr;
  ++p;
  size_t n = 0;
  bool overflow = false;
  for (;;) {
    char c = *p++;
    if (c == '\0') return nullptr;  // cut off before the closing quote
    if (c == '"') break;
    if ((unsigned char)c < 0x20) return nullptr;  // raw control characters are not allowed
    if (c == '\\') {
      char e = *p++;
      switch (e) {
        case '"': case '\\': case '/': c = e; break;
        case 'b': c = '\b'; break;
        case 'f': c = '\f'; break;
        case 'n': c = '\n'; break;
        case 'r': c = '\r'; break;
        case 't': c = '\t'; break;
        case 'u': {
          int code = 0;
          for (int i = 0; i < 4; i++) {
            int h = hexValue(p[i]);
            if (h < 0) return nullptr;
            code = code * 16 + h;
          }
          p += 4;
          c = (code > 0 && code < 0x80) ? (char)code : '?';
          break;
        }
        default: return nullptr;
      }
    }
    if (dest && n + 1 < cap) dest[n++] = c;
    else overflow = true;
  }
  if (dest && cap) dest[n] = '\0';
  if (cut) *cut = overflow;
  return p;
}

// Reads a JSON number (strict grammar: no hex, inf, nan, leading '+' or leading zeros).
inline const char *readNumber(const char *p, double *value) {
  const char *start = p;
  if (*p == '-') ++p;
  if (*p == '0') {
    ++p;
  } else if (*p >= '1' && *p <= '9') {
    while (isDigit(*p)) ++p;
  } else {
    return nullptr;
  }
  if (*p == '.') {
    ++p;
    if (!isDigit(*p)) return nullptr;
    while (isDigit(*p)) ++p;
  }
  if (*p == 'e' || *p == 'E') {
    ++p;
    if (*p == '+' || *p == '-') ++p;
    if (!isDigit(*p)) return nullptr;
    while (isDigit(*p)) ++p;
  }
  if (value) {
    char *end = nullptr;
    *value = strtod(start, &end);
    if (end != p) return nullptr;
  }
  return p;
}

inline const char *readWord(const char *p, const char *word) {
  size_t n = strlen(word);
  return strncmp(p, word, n) == 0 ? p + n : nullptr;
}

inline const char *skipValue(const char *p, int depth);

// Walks the object whose '{' is at p, calling onMember(key, keyFits, value, depth) for each member.
// onMember must consume the value starting at `value` and return the position after it (or null).
template <typename OnMember>
inline const char *forEachMember(const char *p, int depth, OnMember &&onMember) {
  if (*p != '{' || depth > kMaxDepth) return nullptr;
  p = skipSpace(p + 1);
  if (*p == '}') return p + 1;
  for (;;) {
    char key[24];
    bool cut = false;
    p = readString(p, key, sizeof key, &cut);
    if (!p) return nullptr;
    p = skipSpace(p);
    if (*p != ':') return nullptr;
    p = onMember((const char *)key, !cut, skipSpace(p + 1), depth + 1);
    if (!p) return nullptr;
    p = skipSpace(p);
    if (*p == '}') return p + 1;
    if (*p != ',') return nullptr;
    p = skipSpace(p + 1);
  }
}

inline const char *skipArray(const char *p, int depth) {
  if (*p != '[' || depth > kMaxDepth) return nullptr;
  p = skipSpace(p + 1);
  if (*p == ']') return p + 1;
  for (;;) {
    p = skipValue(p, depth + 1);
    if (!p) return nullptr;
    p = skipSpace(p);
    if (*p == ']') return p + 1;
    if (*p != ',') return nullptr;
    p = skipSpace(p + 1);
  }
}

// Checks and steps over any JSON value.
inline const char *skipValue(const char *p, int depth) {
  if (depth > kMaxDepth) return nullptr;
  switch (*p) {
    case '"': return readString(p, nullptr, 0, nullptr);
    case '{':
      return forEachMember(p, depth, [](const char *, bool, const char *value, int d) {
        return skipValue(value, d);
      });
    case '[': return skipArray(p, depth);
    case 't': return readWord(p, "true");
    case 'f': return readWord(p, "false");
    case 'n': return readWord(p, "null");
    default: return readNumber(p, nullptr);
  }
}

inline bool keyIs(const char *key, bool keyFits, const char *name) { return keyFits && strcmp(key, name) == 0; }

// A string member: copied into dest, or dest left empty when the value is null or not a string.
// *cut (if given) is set when the string did not fit.
inline const char *stringField(const char *p, int depth, char *dest, size_t cap, bool *cut = nullptr) {
  dest[0] = '\0';
  if (cut) *cut = false;
  if (*p == '"') return readString(p, dest, cap, cut);
  return skipValue(p, depth);
}

// A number member: has is false when the value is null, not a number, or too large for a float.
inline const char *numberField(const char *p, int depth, bool &has, float &out) {
  has = false;
  out = 0.0f;
  if (*p != '-' && !isDigit(*p)) return skipValue(p, depth);
  double v = 0.0;
  p = readNumber(p, &v);
  if (p && isfinite((float)v)) {
    has = true;
    out = (float)v;
  }
  return p;
}

// "frame_size":[w,h] with two whole, non-negative sizes. Anything else leaves both at 0.
inline const char *frameSizeField(const char *p, int depth, int &width, int &height) {
  width = height = 0;
  const char *start = p;
  double v[2];
  if (*p == '[') {
    const char *q = skipSpace(p + 1);
    if ((q = readNumber(q, &v[0])) && *(q = skipSpace(q)) == ',' &&
        (q = readNumber(skipSpace(q + 1), &v[1])) && *(q = skipSpace(q)) == ']') {
      bool ok = true;
      for (double d : v) ok = ok && d >= 0.0 && d <= 100000.0 && d == floor(d);
      if (ok) {
        width = (int)v[0];
        height = (int)v[1];
      }
      return q + 1;
    }
  }
  return skipValue(start, depth);
}

// A state cut to fit its field is kept for display but never matched against the score keys.
inline const char *readPrediction(const char *p, int depth, VerdictInfo &out, const char *&scores, bool &stateCut) {
  out.state[0] = out.decision[0] = '\0';
  out.hasWaterY = out.hasConfidence = false;
  out.waterY = out.confidence = 0.0f;
  out.frameWidth = out.frameHeight = 0;
  scores = nullptr;
  stateCut = false;
  if (*p != '{') return skipValue(p, depth);  // e.g. "prediction":null
  return forEachMember(p, depth, [&](const char *key, bool fits, const char *value, int d) -> const char * {
    if (keyIs(key, fits, "state")) return stringField(value, d, out.state, sizeof out.state, &stateCut);
    if (keyIs(key, fits, "decision")) return stringField(value, d, out.decision, sizeof out.decision);
    if (keyIs(key, fits, "water_y")) return numberField(value, d, out.hasWaterY, out.waterY);
    if (keyIs(key, fits, "frame_size")) return frameSizeField(value, d, out.frameWidth, out.frameHeight);
    if (keyIs(key, fits, "state_scores")) {
      const char *end = skipValue(value, d);
      scores = (end && *value == '{') ? value : nullptr;
      return end;
    }
    return skipValue(value, d);
  });
}

}  // namespace verdict_json

// Fills `out` from one verdict document. Returns true when json is a well-formed JSON object
// (whitespace allowed around it) with a non-empty string "status". Returns false, with `out`
// zeroed, for a null pointer, empty or truncated text, malformed JSON, anything that is not an
// object, or a missing, null or empty status. Missing or null fields are left empty, false or 0;
// strings longer than their field are cut to fit.
inline bool parseVerdict(const char *json, VerdictInfo &out) {
  using namespace verdict_json;
  out = VerdictInfo{};
  if (!json) return false;
  const char *p = skipSpace(json);
  if (*p != '{') return false;

  const char *scores = nullptr;
  bool stateCut = false;
  p = forEachMember(p, 1, [&](const char *key, bool fits, const char *value, int d) -> const char * {
    if (keyIs(key, fits, "frame_id")) return stringField(value, d, out.frameId, sizeof out.frameId);
    if (keyIs(key, fits, "status")) return stringField(value, d, out.status, sizeof out.status);
    if (keyIs(key, fits, "error")) return stringField(value, d, out.error, sizeof out.error);
    if (keyIs(key, fits, "prediction")) return readPrediction(value, d, out, scores, stateCut);
    return skipValue(value, d);
  });
  if (!p || *skipSpace(p) != '\0' || !out.status[0]) {
    out = VerdictInfo{};
    return false;
  }

  // The predicted state's own score. The object was already checked above, so this walk succeeds.
  if (scores && out.state[0] && !stateCut) {
    forEachMember(scores, 3, [&](const char *key, bool fits, const char *value, int d) -> const char * {
      if (keyIs(key, fits, out.state)) return numberField(value, d, out.hasConfidence, out.confidence);
      return skipValue(value, d);
    });
  }
  return true;
}
