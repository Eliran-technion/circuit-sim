// I2C OLED: an SSD1306 128x64 at address 0x3C on A4 (SDA) and A5 (SCL), driven with
// plain Wire commands. It draws a frame and a bar that grows by 8 pixels a picture.
#include <Wire.h>

const uint8_t OLED = 0x3C;
const uint8_t INIT[] = {0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0x8D, 0x14, 0x20,
                        0x00, 0xA1, 0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40,
                        0xA4, 0xA6, 0xAF};
uint8_t picture = 0;

uint8_t command(uint8_t value) {
  Wire.beginTransmission(OLED);
  Wire.write(0x00);
  Wire.write(value);
  return Wire.endTransmission();
}

void setup() {
  Serial.begin(9600);
  Wire.begin();
  uint8_t error = command(INIT[0]);
  for (uint8_t k = 1; k < sizeof(INIT); k++) command(INIT[k]);
  Serial.println(error == 0 ? "oled found" : "oled missing");
}

uint8_t pixels(int index) {
  int column = index % 128;
  int page = index / 128;
  if (column == 0 || column == 127) return 0xFF;
  uint8_t bits = 0;
  if (page == 0) bits |= 0x01;
  if (page == 7) bits |= 0x80;
  int bar = 8 * (picture % 15);
  if (page >= 3 && page <= 4 && column >= 4 && column < 4 + bar) bits = 0xFF;
  return bits;
}

void loop() {
  command(0x21); command(0); command(127);
  command(0x22); command(0); command(7);
  for (int index = 0; index < 1024; index += 16) {
    Wire.beginTransmission(OLED);
    Wire.write(0x40);
    for (int k = 0; k < 16; k++) Wire.write(pixels(index + k));
    Wire.endTransmission();
  }
  Serial.print("picture ");
  Serial.println(picture);
  picture++;
  delay(100);
}
