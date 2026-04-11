# ⚡ EV ChargeShare

> A community-driven platform for smart EV charging access — connect private charger owners with nearby EV drivers.

![React](https://img.shields.io/badge/React-20232A?style=flat&logo=react&logoColor=61DAFB)
![Django](https://img.shields.io/badge/Django-092E20?style=flat&logo=django&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-316192?style=flat&logo=postgresql&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat&logo=vite&logoColor=white)
![TailwindCSS](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=flat&logo=tailwind-css&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-yellow.svg)

EV ChargeShare bridges the gap between underutilized private chargers and EV drivers struggling to find available charging points. Hosts list their chargers; drivers discover, book, and charge — with zero double-booking guaranteed by an atomic conflict resolution algorithm.

---

## Features

| Feature | Description |
|---|---|
| 🗺️ Map-based discovery | Interactive Leaflet map with radius filtering and real-time charger markers |
| 📅 Time-slot booking | Granular availability calendars with instant booking confirmation |
| 🔒 Conflict resolution | Atomic FCFS algorithm eliminates double bookings under concurrent load |
| 📍 Auto geolocation | Browser Geolocation API surfaces nearby chargers instantly on load |
| 🧑‍💼 Host dashboard | Manage chargers, bookings, schedules, and earnings in one place |
| 📡 Live availability | Real-time charger status so drivers never make wasted trips |

---

## Architecture

```
┌─────────────────────┐     REST API      ┌─────────────────────┐     ORM/SQL      ┌─────────────────────┐
│     Frontend        │ ────────────────► │      Backend        │ ───────────────► │     Database        │
│                     │                   │                     │                  │                     │
│  React + Vite       │                   │  Django + DRF       │                  │  PostgreSQL (prod)  │
│  Tailwind CSS       │                   │  JWT Auth           │                  │  SQLite (dev)       │
│  Leaflet + OSM      │                   │  Booking Logic      │                  │                     │
└─────────────────────┘                   └─────────────────────┘                  └─────────────────────┘
```

---

## Getting Started

### Prerequisites

- Python 3.10+
- Node.js 18+
- PostgreSQL (for production) or SQLite (for development)

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/your-username/ev-chargeshare.git
cd ev-chargeshare
```

**Backend setup:**

```bash
cd backend
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env            # Add your DB credentials and secret key
python manage.py migrate
python manage.py runserver
```

**Frontend setup** (new terminal):

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. The Django API runs on port `8000`.

---

## How the Booking Algorithm Works

When multiple EV drivers attempt to book the same slot simultaneously, the system guarantees exactly one confirmation with no double bookings:

1. **Request received** — driver submits a slot booking via the REST API.
2. **Row-level lock acquired** — backend issues `SELECT FOR UPDATE` on the target slot in PostgreSQL.
3. **Availability checked** — if the slot is free, it is marked `PENDING` with the request timestamp.
4. **Earliest request wins** — if multiple requests race, the earliest valid timestamp is confirmed; all others are rejected with alternative slot suggestions.
5. **Lock released** — transaction commits atomically; both driver and host receive instant notifications.

This approach guarantees ACID compliance, eliminates race conditions, and scales horizontally since locking is enforced at the database layer — not the application layer.

---

## User Roles

### 🔌 Charger Host
- Register and manage one or more private chargers
- Define weekly availability schedules with custom slot durations
- Accept, decline, or reschedule incoming booking requests
- View earnings summaries and charger utilization analytics

### 🚗 EV Driver
- Discover nearby chargers on an interactive map
- Filter by connector type, distance, and price range
- Book time slots with instant confirmation
- Rate and review charger hosts after each session

---

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | React + Vite | Component-based SPA |
| Styling | Tailwind CSS | Utility-first responsive design |
| Backend | Django + DRF | REST API and business logic |
| Auth | JWT (SimpleJWT) | Secure token-based authentication |
| Database (dev) | SQLite | Lightweight local development |
| Database (prod) | PostgreSQL | ACID-compliant production database |
| Maps | Leaflet + OpenStreetMap | Interactive charger map |
| Location | Browser Geolocation API | Auto-detect user position |
| Version Control | Git + GitHub | Source code management |

---

## Project Structure

```
ev-chargeshare/
├── backend/
│   ├── accounts/          # User registration, auth, JWT
│   ├── chargers/          # Charger CRUD, availability scheduling
│   ├── bookings/          # Booking logic, conflict resolution
│   ├── manage.py
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── components/    # Reusable UI components
│   │   ├── pages/         # Route-level page components
│   │   ├── services/      # Axios API service layer
│   │   └── main.jsx
│   ├── index.html
│   └── package.json
└── README.md
```

---

## Environment Variables

Create a `.env` file in the `backend/` directory based on `.env.example`:

```env
SECRET_KEY=your-django-secret-key
DEBUG=True
DATABASE_URL=postgresql://user:password@localhost:5432/ev_chargeshare
ALLOWED_HOSTS=localhost,127.0.0.1
```

---

## Roadmap

- [ ] AI-based demand prediction for charger availability
- [ ] Dynamic pricing engine (time-of-use rates)
- [ ] React Native mobile application (Android + iOS)
- [ ] OCPP smart charger hardware integration
- [ ] FAME India government EV database sync
- [ ] Carbon footprint tracker per charging session
- [ ] Multi-language support (Hindi + regional languages)

---

## Contributing

Pull requests are welcome! For major changes, please open an issue first to discuss what you'd like to change.

```bash
# 1. Fork the repository
# 2. Create your feature branch
git checkout -b feature/your-feature-name

# 3. Commit your changes
git commit -m "feat: describe your change"

# 4. Push to your branch
git push origin feature/your-feature-name

# 5. Open a Pull Request on GitHub
```

Please make sure to update tests as appropriate.

---

## References

- International Energy Agency, *Global EV Outlook 2023*
- Government of India, *National Electric Mobility Mission Plan (NEMMP)*
- IEEE 2030.1.1-2021, *Standard Technical Specifications of a DC Quick Charger for EVs*

---

## License

This project is licensed under the [MIT License](LICENSE).

---

<p align="center">Built by <strong>Krish Kumar</strong> · Amity University, Jharkhand · 2024</p>
