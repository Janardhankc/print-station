# ChittiDukan Local Print Station

A lightweight web app that runs on the store owner's PC connected to a Xerox / laser printer.

## Features
- **Passport-Calendar UI**: Month grid with color-coded day cells (Pending Approval, Printing Now, Printed & Ready) and per-day request queue.
- **Automate vs Manual Approval**:
  - **Automate**: Polls ChittiDukan every 4 seconds, atomically locks each incoming request via `/claim` (preventing duplicate prints), spools it directly to the selected OS Xerox printer, and marks it ready.
  - **Manual Approval**: Holds requests in the selected-day queue for file preview, Approve & Print, or Reject.
- **B&W & Colour Auto-Routing**: Assign separate printers for Black & White Xerox and Colour jobs. Each incoming order or print upload is automatically routed to the correct printer based on its color specification, with manual destination override and test-print verification available.
- **Zero-dependency Node 20 runtime**: Uses native Windows PowerShell / macOS & Linux CUPS (`lp` / `lpstat`) commands safely with `shell: false`, plus a Virtual Xerox Test Printer mode when testing without hardware.

## Run on Store PC
```bash
cd print-station
npm start
```
Then open `http://127.0.0.1:4321` in your browser and sign in with your ChittiDukan store credentials.
