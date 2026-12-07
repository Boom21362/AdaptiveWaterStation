# Capture-to-verdict latency test

1. On a laptop on the station's Wi-Fi, run `node Testing/latency/server.mjs` from the repository root. It accepts LAN connections on port 3000 (override with `PORT`). Use a trusted test network.
2. In the main board's local `secrets.h`, set `#define LATENCY_API_URL "http://192.168.1.42:3000/samples"`, replacing the address with the laptop's Wi-Fi IPv4 address. Build and flash the main board with its usual Wi-Fi and AWS settings. Leaving the define out enables serial-only testing.
3. Open Serial Monitor at 115200 baud. Once AWS connects, send `A` to request a frame. Send `L` to show the latest latency result, even when live logging is off. Send `?` for the command menu. Vision logging defaults to on and toggles with `V`.
4. Match the frame ID and milliseconds on Serial with the record at `http://localhost:3000/samples` on the laptop. Stop the server and request another frame to check that serial measurements continue.

Both timestamps use the main board's clock, from issuing the camera command to the MQTT callback for that frame. Successful verdicts (`ok`) and cloud errors (`error`) have a duration. A pending frame replaced by a newer submission is reported as `timeout` if its wait interval expired, or `superseded` otherwise. Those outcomes and `upload_unconfirmed` have null duration. Captures that never produce a submitted JPEG have no frame ID.

The optional HTTP worker sends samples independently of serial logging. Uploads are best effort, with an eight-sample queue and no retry. The server retains the latest 1000 samples in RAM until restart.
