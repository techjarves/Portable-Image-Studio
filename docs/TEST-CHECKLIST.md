# Test checklist

Do this once on each computer. Write **yes** or **no** after each line, and what you saw if it is no.

## Before you start

- Copy the whole `Portable-Image-Studio` folder to a USB drive (exFAT is best), and start it from that drive. The `models` folder goes with it, so nothing large has to be downloaded again.
- Close games, video editors and other apps that use the graphics card.
- The first start needs internet: about 1.1 GB with an NVIDIA card, much less without one.

## 1. Start

- Windows: double-click `windows.bat`. Linux: run `bash linux.sh` in the folder.

1. Setup shows its progress in the browser, finishes without an error, and the app opens on the same page:
2. Any warning or question from the system (write its words):
3. The browser opens with the app:

## 2. Look

4. Settings > This computer shows the right graphics card:
5. Models: which one says **Recommended**:

## 3. Use

6. Make a picture. It looks right, not black, gray or noisy:
7. **Edit a photo** with one of your own photos. The change is right:
8. Press **Stop** while a picture is being made. It stops, and the next picture works:
9. Settings > Change folder opens a window to choose a folder:
10. Close the black window, turn the internet off and start again. The app opens and makes a picture:

## 4. Speed test

Close the app first. Leave the computer alone while it runs.

- Windows: open the `setup` folder and double-click `speed-test.bat`.
- Linux: run `bash linux.sh --speed-test`.

It times every downloaded model: loading, two pictures and a photo edit. On a graphics card it also looks for the fastest settings. Stop it at any time by closing the window; what it has measured so far is saved.

## Send back

- Your answers to 1 to 10.
- The folder `data/speed-test/windows` or `data/speed-test/linux`. It has the times, the computer's parts and the test pictures. It has no names, folder paths or pictures of yours.
- If something failed, also `runtime/windows/engine.log` or `runtime/linux/engine.log`. This one can show folder names.
