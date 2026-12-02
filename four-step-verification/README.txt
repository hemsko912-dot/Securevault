Four-Step Verification (Frontend)
Password -> Face Recognition -> Liveness Detection -> OTP

HOW TO RUN
1. Unzip the folder.
2. Open the folder in VS Code and run index.html with the "Live Server" extension
   (camera needs http://localhost or HTTPS; double-click may also work in Chrome/Edge).
3. Allow camera access. Internet is needed on first load (face-api.js models via CDN).

FILES
index.html  - page structure
style.css   - styling
script.js   - all logic (registration, 4 verification steps)

NOTES
- Demo only: data is stored in localStorage and the OTP is shown in a pop-up.
- For a real system, move password hashing, face data storage and OTP sending to a backend.
- Tune MATCH_DIST (face strictness) and the EAR values (blink sensitivity) in script.js.
