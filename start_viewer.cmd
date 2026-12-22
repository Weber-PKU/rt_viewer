@echo off
rem Start the RT viewer on every project in ..\rt_projects and open it in the browser.
rem Close this window (or press Ctrl+C) to stop it. To change what it uses, set before starting:
rem   RTV_PYTHON    the Python with the packages of requirements.txt (default: the conda environment eiwmac, else python)
rem   RTV_PROJECTS  the folder that holds the projects
setlocal
cd /d "%~dp0"
if not defined RTV_PYTHON if exist "%USERPROFILE%\.conda\envs\eiwmac\python.exe" set "RTV_PYTHON=%USERPROFILE%\.conda\envs\eiwmac\python.exe"
if not defined RTV_PYTHON set "RTV_PYTHON=python"
if not defined RTV_PROJECTS set "RTV_PROJECTS=..\rt_projects"
"%RTV_PYTHON%" -s server.py --projects-root "%RTV_PROJECTS%" --port 8765 --open
pause
