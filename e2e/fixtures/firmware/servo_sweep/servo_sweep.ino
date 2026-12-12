// Servo sweep: a servo's signal on D9 swept from 0 to 180 degrees and back, 10 degrees
// every 50 ms, with the Servo library.
#include <Servo.h>

Servo servo;

void setup() {
  servo.attach(9);
  Serial.begin(9600);
}

void loop() {
  for (int angle = 0; angle <= 180; angle += 10) {
    servo.write(angle);
    Serial.print("angle ");
    Serial.println(angle);
    delay(50);
  }
  for (int angle = 170; angle > 0; angle -= 10) {
    servo.write(angle);
    delay(50);
  }
}
