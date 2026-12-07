# Cloud-controlled filling

With `VISION_AUTO_STOP=1` (the default in `config.h`), confirming a bottle requests
a frame and leaves the pump off until a matching cloud verdict says
`prediction.decision: "keep_filling"`. A verdict has this envelope:

```json
{"frame_id":"<uploaded frame id>","status":"ok","prediction":{"state":"below_frame","decision":"keep_filling"}}
```

`stop`, `unknown`, cloud errors, and missing decisions lock the pump off. A frame
must have started after this bottle's confirmation. Replies for an idle frame,
another frame, or a previous bottle cannot authorize filling. A manual stop,
sensor removal, and the optional volume/time cutoff also cannot be undone by a
later verdict. Remove the bottle to reset the latch. This sketch drives the pump
relay; `/valve/close` remains an alias of `/pump/stop`.

`VISION_CONTROL_TIMEOUT_MS` defaults to 15000 ms, including camera transfer,
upload and cloud inference. The first deadline starts at bottle confirmation;
subsequent permission expires relative to the accepted frame's capture start,
not reply receipt. New uploads, malformed replies, and duplicates never extend
the deadline. A missing camera or network therefore leaves the pump off or locks
it off when permission expires. Tune this value using measured round-trip time
and flow rate before operating with water. The existing optional
`ENABLE_SAFETY_CUTOFF`, `MAX_FILL_MS`, and `MAX_FILL_ML` remain independent.

`VISION_AUTO_STOP=0` restores legacy sensor-only operation, including immediate
pump start on confirmed arrival. `V` controls logging only; it cannot disable
control. Pump transitions, accepted control verdicts, permission expiry, camera
failures and AWS connection changes always print to Serial at 115200 baud.
Camera diagnostic commands lock an active bottle off because those paths block
sensor polling. An HTTP image request during an active capture and bottle returns
503 so the client can retry without blocking the fill checks. The dashboard distinguishes waiting for AI from filling and locked off.

The deadline is checked by the Arduino loop, not a hardware watchdog. Existing
synchronous network reconnects, web transfers and sensor calls can delay checks.
This change does not establish a guaranteed physical valve closure time. Verify
relay polarity, bottle removal, cloud disconnect, late replies and camera failure
on the connected station before use. No backend deployment or flashing is part
of this change.

Host checks (run each compiled executable after building):

```text
g++ -std=c++17 -Wall -Wextra -Werror firmware/s3MainSensorCode/test/verdict_parser_test.cpp -o verdict_parser_test
g++ -std=c++17 -Wall -Wextra -Werror firmware/s3MainSensorCode/test/fill_guard_test.cpp -o fill_guard_test
g++ -std=c++17 -Wall -Wextra -Werror firmware/s3MainSensorCode/test/cam_frame_reader_test.cpp -o cam_frame_reader_test
```

For the board build, copy `secrets.example.h` to local `secrets.h` (never commit
credentials) and compile with Arduino CLI or Arduino IDE for ESP32 Dev Module,
using this repository's `AwsIot` and `StationCloud` libraries.
