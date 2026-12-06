# Station camera and waterline inference

The station's ESP32 uploads its own camera frames. No laptop is involved. Each frame goes over MQTT to AWS IoT Core. A worker runs the frame through the water-level model on an always-on SageMaker endpoint, saves the result, and sends the verdict back to the station over MQTT. The latest frame and verdict are also published at two public HTTPS URLs.

```
ESP32 --MQTT--> IoT rule --> SQS --> worker (stripe-lab EC2) --> SageMaker WaterNet
  ^                                     |
  +--------- MQTT verdict --------------+--> S3 results/, public live.jpg + verdict
```

## Station firmware

`firmware/s3MainSensorCode` captures and uploads frames by itself once it is connected to AWS IoT:

- With no bottle, it sends one frame every 10 s (`VISION_IDLE_INTERVAL_MS`), so the public `live.jpg` stays fresh.
- When a bottle arrives, it sends a frame at once.
- While a bottle is present, frames go back to back. Each one is sent after the previous frame's verdict arrives, or after 5 s (`VISION_VERDICT_WAIT_MS`).

Override either interval with a `#define` in `secrets.h`. A frame takes 1 to 3 s to cross the camera's 115200-baud UART. `loop()` reads it a chunk at a time, so the ultrasonic check that stops the pump when the bottle is removed keeps running during the transfer. `CamFrameReader.h` holds that parser. Its PC test is `firmware/s3MainSensorCode/test/cam_frame_reader_test.cpp`.

The board keeps one 40 KB frame buffer, the camera's own limit. This ESP32 has no PSRAM, and two 65 KB buffers left too little memory for the TLS connection to AWS. `/live.jpg`, `/latest.jpg` and the board's web page all show the latest frame.

`loop()` runs StationCloud's `cloudLoop()`, which owns the AWS IoT connection, sends station telemetry and receives verdicts. Frame uploads (~1 s each) run on a separate task. A mutex lets only one of them use the MQTT client at a time; while an upload holds it, `loop()` skips `cloudLoop()` for that pass. While AWS is unreachable, each reconnect attempt (about every 5 s) pauses `loop()` for a few seconds, as StationCloud always did.

The Serial Monitor shows `[VISION]` lines for each frame, upload and verdict, and free memory. `V` hides or shows them, and `A` or `C` takes a frame now.

| Interface | Use |
| --- | --- |
| MQTT over TLS, port 8883 | The station's AWS01 certificate and the region's IoT Data-ATS hostname. |
| `water/AWS01/frames/<frame-id>` | One raw JPEG per message, QoS 1, at most 128 KiB. The frame ID is 1 to 64 letters, digits, underscores or hyphens, unique per capture. |
| `water/AWS01/verdict` | Subscribe with QoS 1. Match the returned `frame_id` before using `prediction.water_y`. |
| Station `POST /analyze` | Capture and upload a frame now instead of at the next scheduled time. Read the result from `/verdict`. |
| Station `GET /live.jpg` | The most recent frame the station captured. It does not start a capture. |
| Station `GET /verdict` | The status of the most recently uploaded frame. |
| CloudFront `/live.jpg` and `/verdict` | The latest frame and the latest completed result. Compare the JPEG's `x-amz-meta-frame-id` header to the JSON's `frame_id`. |
| Private S3 `results/AWS01/<frame-id>.json` | The saved result for one frame, with its SHA-256 and checkpoint identity. |

Malformed JPEGs return an error verdict. Transient failures are retried through SQS, and messages that keep failing go to the dead-letter queue. Retrying a frame that already has a saved result republishes that result.

## Crop

The December 6 WaterNet checkpoint supplies the water-row logits and the no-visible-water logit. The export removes the shoulder and wrapper heads. Returned `water_y` is in original JPEG pixels down from the top, or null if the probability of no visible water is at least 0.5. A null result is not a measurement of an empty bottle.

The crop defaults to the entire frame. Set `--roi left,top,right,bottom` as fractions of the frame once the camera mount is fixed. Include some stripe card on both sides, as in the training crops. The crop matters. On a hand-held 600×800 test photo (`IMG_9239`), the whole-frame crop put the waterline at row 232, on the hand, while the visible waterline was near row 385. Crops around the stripe card gave rows 383 to 389. The ROI is an endpoint setting, so changing it means re-running `deploy.py`. Check real station frames before using the readings for control.

## Provision

Use Python 3, AWS CLI v2 with deployment credentials, Docker with a Linux engine, and an x86 CPU SageMaker real-time instance quota. Run these commands from this directory. If regenerating the archive, use the training environment (torch, torchvision, OpenCV and numpy), the original lab directory containing waternet.py, and the trained run's checkpoint.

```powershell
python export_waternet.py <stripe-lab-source-directory> <waternet.pt> model.tar.gz
python deploy.py --region ap-southeast-2 --instance ml.m5.large --roi 0,0,1,1
python deploy_mqtt.py
```

`deploy.py` prints Bucket, LiveURL and EndpointName. The storage stack creates a private bucket, an ECR repository and a CloudFront distribution that can read only `live.jpg` and `verdict`. The endpoint stack starts one instance that stays allocated between requests. The model archive is content-addressed, and the image tag is immutable. If a local `docker push` cannot finish, `python cloud_build.py` builds and pushes the same image inside AWS.

`deploy_mqtt.py` installs the IoT rule, the queue, an extra IoT policy on the AWS01 certificate (frame publish and verdict subscribe; the existing policy is unchanged) and the worker on the SSM-managed `stripe-lab` host. Run only one worker. Its systemd unit is `station-vision.service`. Stopping that host stops all verdicts.

## Test without the station

With a signed-in AWS identity allowed to connect, publish frames and subscribe to verdicts, this uploads a JPEG through the same MQTT route and prints the matching verdict. `--test` runs the real queue, model, recording and MQTT reply but leaves the public `live.jpg` and `verdict` alone.

```powershell
python -m pip install "boto3[crt]>=1.42" Pillow
python mqtt_frame.py --test --jpeg bottle.jpg
```

## Cost and teardown

The endpoint is billed by the hour while it exists: US$0.144/h for `ml.m5.large` in Sydney, about US$3.46 a day. Frame rate barely changes the cost. Delete the endpoint stack to stop the charges:

```powershell
aws cloudformation delete-stack --stack-name station-vision-endpoint --region ap-southeast-2
aws cloudformation wait stack-delete-complete --stack-name station-vision-endpoint --region ap-southeast-2
```

Delete `station-vision-storage` separately to remove public access. That stack keeps the private bucket (including results) and the ECR repository.
