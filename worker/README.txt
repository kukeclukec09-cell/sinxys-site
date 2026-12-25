SINXY WORKER  -  let your own PC do the YouTube downloads
=========================================================

YouTube blocks the website's server, but not your home internet. This little
program runs on your PC, grabs YouTube videos for the site, and sends them
back. Your PC is also much faster than the free server. Close it and the site
simply goes back to trying on its own.

ONE-TIME SETUP (Windows)
1. Press the Windows key, type PowerShell, open it, and run these three lines
   (answer Y if it asks to accept terms):

     winget install OpenJS.NodeJS.LTS
     winget install yt-dlp.yt-dlp
     winget install Gyan.FFmpeg

   Then CLOSE the PowerShell window.

2. In the Render dashboard, open your service -> Environment, add:
     WORKER_TOKEN = (the token in settings.env, the SINXY_TOKEN line)
   Save, and let it redeploy.

EVERY TIME YOU WANT IT ON
3. Double-click start-worker.bat and leave the window open.
   It should say "Connected. Waiting for jobs."
   Now YouTube links on the site (and Spotify songs) go through your PC.

KEEP IT UP TO DATE
   If YouTube changes something and downloads start failing, run:
     winget upgrade yt-dlp.yt-dlp

NOTES
- settings.env holds your secret token. Do not share it or upload it anywhere.
- Your PC must be on, awake and online while people use the site.
