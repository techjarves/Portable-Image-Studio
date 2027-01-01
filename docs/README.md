# Portable Image Studio

Create and edit images on your own computer. One folder works on Windows, Linux and macOS, with no account and no cloud.

## Start

1. Copy the whole folder to your computer or an external drive. exFAT drives work.
2. Start it:
   - **Windows:** double-click `windows.bat`
   - **macOS:** open Terminal, type `bash `, drag `mac.sh` into the window and press Return
   - **Linux:** run `bash linux.sh` in a terminal
3. The first start on each system downloads what that system needs. After that it works offline.
4. Your browser opens. Download a model, describe a picture and press **Make it**. The picture forms on the middle card. Click it to see it in full.

Keep the terminal window open while you use the app. Close it to stop.

## Using it

- **Edit a photo:** drop, paste or add up to three photos, then say what to change. **Edit this** starts from a picture you made.
- **Theme, number of pictures, steps and seed** are under Settings. The theme follows your computer until you choose one.
- **Library:** the link at the top opens every picture. Type a word in the box at the bottom to find pictures made with it. Point at one to edit, save or delete it. The two buttons at the top switch between cards and a list. Tick pictures to download or delete several at once; several pictures download as one zip file.
- **Keyboard:** Enter makes the picture, Shift + Enter starts a new line, Esc switches between the home screen and the picture, the arrow keys move through your pictures. **Back to first** under the cards rolls straight back to the first card. Back always returns to the screen you came from.

## What your computer needs

| System | Needed |
|---|---|
| Windows | Windows 10 or 11, 64-bit. A current graphics driver. If Microsoft's Visual C++ runtime is missing, setup asks before opening Microsoft's installer. |
| macOS | Apple Silicon and macOS 26 or newer |
| Linux | 64-bit Intel or AMD, glibc 2.38 or newer (for example Ubuntu 24.04), `libatomic`, `libgomp`, and for graphics cards the driver and Vulkan loader |

NVIDIA cards use CUDA, other cards use Vulkan, and Macs use Metal. Without a supported card, pictures are made on the processor, which is slow. AMD and Intel graphics cards have not been tested.

## Models

| Model | Download | Creates | Edits photos | License |
|---|---|---|---|---|
| Qwen Image 2.1 | 12.3 GB | Yes | Yes | **Non-commercial use only** (Qwen Research License) |
| FLUX.2 klein 4B | 5.4 GB | Yes | Yes | Apache 2.0, commercial use allowed |
| FLUX.2 klein Small | 4.5 GB | Yes | Yes | Apache 2.0, commercial use allowed |
| Z-Image Turbo | 6.7 GB | Yes | No | Apache 2.0, commercial use allowed |

The app looks at the computer's memory and graphics, picks a model to start with, and labels each one:

| Computer | Qwen Image | FLUX.2 klein 4B | FLUX.2 klein Small | Z-Image |
|---|---|---|---|---|
| Mac, 8 GB | Not a fit | Could work | **Recommended** | Could work |
| Mac, 16 or 18 GB | Could work | **Recommended** | Works well | Works well |
| Mac, 24 GB or more | **Recommended** | Works well | Works well | Works well |
| Graphics card, 4 or 6 GB | Could work | Could work | **Recommended** | Could work |
| Graphics card, 8 or 12 GB | Could work | **Recommended** | Works well | Works well |
| Graphics card, 16 GB or more | **Recommended** | Works well | Works well | Works well |
| Graphics built into a PC's processor, 16 GB | Could work | **Recommended** | Works well | Could work |
| Processor only, 16 GB (very slow) | Not a fit | **Recommended** | Could work | Could work |

"Could work" means the model is larger than the memory it can use, or the computer is slow for it. Where memory is short, the app loads the model in parts for each picture, so a slow USB drive makes it slower still. The limits come from memory measured on a Mac and have not been tested on every kind of computer. If a card's memory cannot be read, the models have no labels.

A model takes more memory while it works than its download size, and photo edits can take the most. Measured at 1024 x 1024:

| Model | Download | Memory, new picture | Memory, photo edit |
|---|---|---|---|
| Qwen Image 2.1 | 12.3 GB | 12 GB | 15 GB |
| FLUX.2 klein 4B | 5.4 GB | 6.1 GB | 6.1 GB |
| FLUX.2 klein Small | 4.5 GB | 5.2 GB | 5.2 GB |
| Z-Image Turbo | 6.7 GB | 7.1 GB | Cannot edit |

FLUX.2 klein 4B and Z-Image share one 2.5 GB file, so the second of the two is a smaller download.

The Qwen files are a community version ([chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized)) with reduced content filtering. You are responsible for what you make with it.

You can also put your own `.safetensors`, `.gguf` or `.ckpt` model in `models/custom`.

## Measured speed

One 1024 x 1024 picture with the model already loaded:

| Computer | Model and quality | Time |
|---|---|---|
| Apple M5 Pro, 24 GB | Qwen Image 2.1, Fast (4 steps) | 33 s |
| Apple M5 Pro, 24 GB | Qwen Image 2.1, Fine (8 steps) | 58 s |
| Apple M5 Pro, 24 GB | Qwen Image 2.1, photo edit, Fast | 53 s |
| Apple M5 Pro, 24 GB | FLUX.2 klein 4B (4 steps) | 16 s |
| Apple M5 Pro, 24 GB | FLUX.2 klein 4B, photo edit | 35 s |
| Apple M5 Pro, 24 GB | FLUX.2 klein Small (4 steps) | 15 s |
| Apple M5 Pro, 24 GB | FLUX.2 klein Small, photo edit | 31 s |
| Apple M5 Pro, 24 GB | Z-Image Turbo (8 steps) | 42 s |

The model starts loading when the app opens, about 10 seconds on that Mac, and the app shows how far it is. A picture asked for sooner waits for it. The model's name is at the top of the home screen: click it to choose another model. The button beside it unloads the model to free memory, and the next picture loads it again. The Models screen has the same button, and shows how much memory the loaded model takes. Making a picture needs some more on top of that.

**Time your own computer:** close the app, then double-click `setup\speed-test.bat` on Windows, or run `bash linux.sh --speed-test` or `bash mac.sh --speed-test`. The report is saved in `data/speed-test`. To check everything else too, follow the [test checklist](TEST-CHECKLIST.md).

## Folders

| Folder | Contents |
|---|---|
| `runtime/windows`, `runtime/linux`, `runtime/mac` | Programs downloaded for each system. Safe to delete; setup downloads them again. |
| `models` | Models, shared by all systems |
| `outputs` | Your pictures and their settings. Deleted pictures move to `outputs/deleted`. **Settings > Change folder** saves new pictures somewhere else; earlier ones stay where they are and still show in the app. If that folder is not connected, new pictures go to `outputs`. |
| `data` | App settings and speed measurements per computer |

## If something goes wrong

- **Setup stopped:** start the launcher again. Downloads continue where they stopped.
- **Repair on macOS or Linux:** `bash mac.sh --setup` or `bash linux.sh --setup`. On Windows, delete `runtime\windows\setup.json` and start again.
- **Not enough memory:** choose a model with a better label, or close other apps that use the graphics card.
- **Engine details:** `runtime/<system>/engine.log`

## Privacy

Pictures, photos and prompts stay on your computer. The app goes online only to download programs and models, and only its own page can use its local server.

## Credits

Image engine: [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (MIT). Runs on [Node.js](https://nodejs.org). Font: Figtree (SIL Open Font License, see `app/ui/fonts/LICENSE.txt`). Model logos: [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT, see `app/ui/logos/LICENSE.txt`); they are trademarks of their owners. App license: see [LICENSE](LICENSE).
