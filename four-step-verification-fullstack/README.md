# Four-Step Verification: Full Stack

Password -> Face recognition -> Liveness detection -> OTP

## Run
1. Install Node.js 18+ from https://nodejs.org
2. In this folder:
       npm install
       copy .env.example .env      (Mac/Linux: cp .env.example .env)
   Edit `.env` and set JWT_SECRET to a long random string.
3. Start:
       npm start
4. Open http://localhost:3000 and allow camera access.
   (First load needs internet for the face-api.js models.)

## OTP
- Default (demo): OTP is printed in the server console and shown as a pop-up (SHOW_DEV_OTP=true).
- Real email OTP: fill SMTP_* in `.env` (Gmail: smtp.gmail.com, port 587, app password) and set SHOW_DEV_OTP=false.
- Real SMS: add Twilio in `sendOtp()` in server.js.

## API
POST /api/register                  username, password, contact, face[128]
POST /api/login/password            -> token (stage 1)
POST /api/login/face                descriptor[128] -> token (stage 2)
GET  /api/login/liveness/challenge  random blinks + head-turn direction
POST /api/login/liveness            descriptor[128] -> token (stage 3)
POST /api/login/otp/send            sends 6-digit code
POST /api/login/otp/verify          code -> final token (stage 4)
GET  /api/me                        protected route (needs final token)

## Security built in
bcrypt password hashing, account lockout (5 fails = 5 min), JWT per step (steps cannot be skipped),
face matching on the server, one-time liveness challenge with timing check, OTP hashed + expires in 2 min +
5 tries + 30s resend cooldown, rate limiting.

## Files
server.js  - Express API     db.js - JSON-file storage (swap for MongoDB/MySQL)
public/    - frontend (index.html, style.css, script.js)
