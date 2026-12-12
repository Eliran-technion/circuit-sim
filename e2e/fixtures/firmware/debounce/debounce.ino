// Button debounce: a push button from D2 to GND (internal pull-up) toggles the LED on
// D13 once per press. A level must hold for 50 ms before it counts.
const int BUTTON = 2;
const int LED = 13;
const unsigned long SETTLE_MS = 50;

int ledState = LOW;
int lastReading = HIGH;
int stableLevel = HIGH;
unsigned long changedAt = 0;
unsigned int presses = 0;

void setup() {
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(LED, OUTPUT);
  Serial.begin(9600);
  Serial.println("debounce ready");
}

void loop() {
  int reading = digitalRead(BUTTON);
  if (reading != lastReading) changedAt = millis();
  if (millis() - changedAt > SETTLE_MS && reading != stableLevel) {
    stableLevel = reading;
    if (stableLevel == LOW) {
      ledState = !ledState;
      presses++;
      Serial.print("presses: ");
      Serial.println(presses);
    }
  }
  lastReading = reading;
  digitalWrite(LED, ledState);
}
