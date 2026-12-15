@echo off
rem Runs the Boulton server and web app together (development sign-in on).
cd /d "%~dp0app"
start "" http://localhost:5177
npm run dev
