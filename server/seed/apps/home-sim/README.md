# Home simulator

A simulated home to try OhJarvis without any real device: lights and a
thermostat. Nothing here controls real hardware. Delete it once you have a
module for your real home system.

## What you can ask

- "Turn on all the lights" / "Switch off the kitchen light"
- "Dim the bedroom to 30 percent"
- "Set the temperature to 22 degrees"
- "What is the state of the house?"

It warns you by itself when the temperature falls below the cold alert.

## Settings

- **rooms**: the rooms that have a light. Default: living room, kitchen, bedroom, office.
- **cold_alert**: warn below this temperature. Default: 16 °C.
