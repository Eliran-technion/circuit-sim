// analogRead: a potentiometer between 5V and GND with its wiper on A0. The reading is
// printed every 100 ms and sets the brightness of an LED on D9 (PWM).
const int LED = 9;

void setup() {
  pinMode(LED, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int value = analogRead(A0);
  Serial.print("A0 = ");
  Serial.println(value);
  analogWrite(LED, value / 4);
  delay(100);
}
