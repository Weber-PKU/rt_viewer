@echo off
rem Start the RT viewer on the campus_rt project and open it in the browser.
rem Close this window (or press Ctrl+C) to stop the server.
cd /d "%~dp0"
start "" http://localhost:8765/
"C:\Users\Weber\.conda\envs\eiwmac\python.exe" -s server.py --project ..\campus_rt --port 8765
pause
