<div align="center">

<img src="../app/ui/icon.svg" width="88" alt="">

# Portable Image Studio

**Make and edit pictures on your own computer.**<br>
One folder for Windows, Linux and macOS. It can even run from a USB drive.<br>
No account, no cloud, no subscription.

[Start](#start) &nbsp;·&nbsp; [Compare the models](#four-models-same-words) &nbsp;·&nbsp; [Which one fits my computer?](#which-model-fits-my-computer) &nbsp;·&nbsp; [Help](#if-something-goes-wrong)

<picture><source media="(prefers-color-scheme: dark)" srcset="images/home-dark.webp"><img src="images/home-light.webp" alt="The home screen: a row of picture cards, with an astronaut in a pink sunset in the middle and a box to describe a new picture below"></picture>

</div>

## Why use it

- **It is portable.** Keep the folder on a USB drive and use it on any of the three systems. Each one downloads only the programs it needs, and they share your models and pictures.
- **It is private.** Your words, photos and pictures stay on your computer. After the first setup and a model download, it works offline.
- **It picks a model for you.** The app looks at your computer's memory and graphics and recommends one model.
- **It edits photos too.** Add a photo and say what to change.
- **It shows what is happening.** You see the picture form, how far it is and the time left.

## Four models, same words

Every model got the same words and the same seed, and had one try at each. Nothing was touched up.

![The same three pictures and one photo edit made by Qwen Image 2.1, FLUX.2 klein 4B, FLUX.2 klein Small and Z-Image Turbo](images/models-compared.webp)

All four wrote the sign correctly. None of them got the cactus count right: the words ask for three, and each picture shows two in full. Small lettering is harder: in a separate poster test, Qwen and Z-Image wrote every word correctly, and FLUX.2 klein Small misspelled two.

| Model | New picture | Photo edit | Download | Memory: new / edit | License |
|---|---|---|---|---|---|
| **Qwen Image 2.1** | 36 s | 60 s | 12.3 GB | 12 / 15 GB | **Non-commercial use only** |
| **FLUX.2 klein 4B** | 17 s | 37 s | 5.4 GB | 6.1 / 6.1 GB | Apache 2.0 |
| **FLUX.2 klein Small** | 17 s | 37 s | 4.5 GB | 5.2 / 5.2 GB | Apache 2.0 |
| **Z-Image Turbo** | 55 s | Cannot edit | 6.7 GB | 7.1 GB | Apache 2.0 |

Times are for one 1024 x 1024 picture on an Apple M5 Pro with 24 GB, with the model already loaded, from the app's own speed test. Loading took 5 to 12 seconds.

The same speed test on an older Windows 11 PC, with a 6 GB NVIDIA GTX 1060 and 16 GB of memory:

| Model | New picture | Photo edit |
|---|---|---|
| **Qwen Image 2.1** | 108 s | 160 s |
| **FLUX.2 klein Small** | 47 s | 107 s |

The first picture after starting takes longer: 152 seconds with Qwen and 63 with FLUX.2 klein Small. On Linux, making and editing pictures was tested with Ubuntu 24.04 inside Windows (WSL) on that PC. A computer that runs only Linux has not been timed yet.

<details>
<summary><b>More about the models</b></summary>

- **Qwen Image 2.1** uses the Qwen Research License, which does not allow commercial use. The files are a community version ([chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized)) with reduced content filtering. You are responsible for what you make with it.
- Qwen also has a **Fine** quality with 8 steps instead of 4. It took 58 seconds in an earlier test on the same Mac.
- FLUX.2 klein 4B and Z-Image share one 2.5 GB file, so the second of the two is a smaller download.
- **Your own model:** add an all-in-one Stable Diffusion 1.5, 2 or XL file (`.safetensors` or `.gguf`), such as `dreamshaper_8.safetensors`. Models split into several files do not work. On the Models screen, press **Add**:
  - **Choose a file** uses a model that is already on your computer, without copying it. It stays where it is, so it does not travel with this folder.
  - **Paste a link** downloads a file, for example from Hugging Face or Civitai. The link has to lead to the `.safetensors` or `.gguf` file itself. The app first checks that the link leads to a model it can use. Sites that ask you to sign in do not work here; download the file in your browser instead.
  - **Open the folder** shows `models/custom`, where you can put the file yourself. It travels with the folder. A `.ckpt` file works only this way, and it cannot be checked, so use one only from a source you trust.
- **LoRA files** give a model a new style or character. Open the **LoRAs** tab on the Models screen and press **Add**. The `.safetensors` file is saved in `models/loras`. Press **Use this** there, or choose it with the **LoRA** button under your description. The app offers a LoRA only for the models it was made for.

</details>

## Start

1. **Get the folder.** On GitHub, choose **Code > Download ZIP** and unpack it on your computer or an external drive. exFAT drives work.
2. **Open it:**

   | System | How |
   |---|---|
   | Windows | Double-click `windows.bat` |
   | macOS | Open Terminal, type `bash `, drag `mac.sh` into the window and press Return |
   | Linux | Run `bash linux.sh` in a terminal |

3. **Wait for the first setup.** After a moment your browser opens and shows the progress. It downloads what that system needs, once, and then the app opens on the same page.
4. **Download a model, describe a picture and press Make it.**

Keep the terminal window open while you use the app. Close it to stop.

## A look inside

<table>
<tr>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="images/picture-dark.webp"><img src="images/picture-light.webp" alt="An open picture with its words, buttons and the other pictures beside it"></picture><br><b>Open a picture</b> to edit it, save it or change its words.</td>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="images/library-dark.webp"><img src="images/library-light.webp" alt="The Library with a grid of pictures and a search box"></picture><br><b>The Library</b> keeps every picture. Find one by its words.</td>
</tr>
</table>

**Good to know**

- A new copy starts with five sample pictures. Open one to see or change its words, or delete it like any other.
- Drop, paste or add up to three photos to edit.
- **Edit this** starts from a picture you made.
- Tick pictures in the Library to download or delete several at once.
- The light or dark theme follows your computer until you choose one.
- **Enter** makes the picture, **Shift + Enter** starts a new line, **Esc** switches between home and the picture, and the arrow keys move through your pictures.

## Which model fits my computer?

The app works this out for you. The **Models** screen marks one model as **Recommended**, and shows the size, memory and license of each before you download.

<picture><source media="(prefers-color-scheme: dark)" srcset="images/models-dark.webp"><img src="images/models-light.webp" alt="The Models screen with the Models and LoRAs tabs, five models and facts about Qwen Image 2.1"></picture>

| Computer | Recommended |
|---|---|
| Mac, 8 GB | FLUX.2 klein Small |
| Mac, 16 or 18 GB | FLUX.2 klein 4B |
| Mac, 24 GB or more | Qwen Image 2.1 |
| Graphics card, 4 or 6 GB | FLUX.2 klein Small |
| Graphics card, 8 or 12 GB | FLUX.2 klein 4B |
| Graphics card, 16 GB or more | Qwen Image 2.1 |
| Graphics built into a PC's processor, 16 GB | FLUX.2 klein 4B |
| Processor only, 16 GB (very slow) | FLUX.2 klein 4B |

You can use the others too. A note on the model says when it is slow on your computer or needs more memory than it has. Where memory is short, the app loads the model in parts for each picture, so a slow USB drive makes it slower still. The limits come from memory measured on a Mac and have not been tested on every kind of computer. If a card's memory cannot be read, no model is recommended.

The model starts loading when the app opens. Click its name at the top of the home screen to choose another one. The button beside it unloads the model to free memory.

## What your computer needs

| System | Needed |
|---|---|
| Windows | Windows 10 or 11, 64-bit. A current graphics driver. If Microsoft's Visual C++ runtime is missing, setup asks before opening Microsoft's installer. |
| macOS | Apple Silicon and macOS 26 or newer |
| Linux | 64-bit Intel or AMD, glibc 2.38 or newer (for example Ubuntu 24.04), `libatomic`, `libgomp`, and for graphics cards the driver and Vulkan loader |

NVIDIA cards use CUDA, other cards use Vulkan, and Macs use Metal. Without a supported card, pictures are made on the processor, which is slow. AMD and Intel graphics cards have not been tested.

## Time your own computer

Close the app, then double-click `setup\speed-test.bat` on Windows, or run `bash linux.sh --speed-test` or `bash mac.sh --speed-test`. The report is saved in `data/speed-test`. To check everything else too, follow the [test checklist](TEST-CHECKLIST.md).

## Update

When there is a newer version, **New version** shows at the top of the app. Download the ZIP again, close the app, then copy the new files over your folder and choose **Replace**. Your models, pictures and settings stay, because the ZIP does not contain those folders.

## If something goes wrong

- **Setup stopped:** press **Try again** on the page, or start the launcher again. Downloads continue where they stopped.
- **Repair on macOS or Linux:** `bash mac.sh --setup` or `bash linux.sh --setup`. On Windows, delete `runtime\windows\setup.json` and start again.
- **Not enough memory:** choose the recommended model, or close other apps that use the graphics card.
- **Engine details:** `runtime/<system>/engine.log`

<details>
<summary><b>What is in the folder</b></summary>

| Folder | Contents |
|---|---|
| `runtime/windows`, `runtime/linux`, `runtime/mac` | Programs downloaded for each system. Safe to delete; setup downloads them again. |
| `models` | Models, shared by all systems |
| `outputs` | Your pictures and their settings. Deleted pictures move to `outputs/deleted`. **Settings > Change folder** saves new pictures somewhere else; earlier ones stay where they are and still show in the app. If that folder is not connected, new pictures go to `outputs`. |
| `data` | App settings and speed measurements per computer |

</details>

## Privacy

Pictures, photos and prompts stay on your computer. The app goes online only to download programs, models and the links you add, and to look once a day for a newer version in this repository. That check sends nothing about you or your pictures. Only the app's own page can use its local server.

## Credits

Image engine: [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (MIT). Runs on [Node.js](https://nodejs.org). Font: Figtree (SIL Open Font License, see `app/ui/fonts/LICENSE.txt`). Model logos: [Lobe Icons](https://github.com/lobehub/lobe-icons) (MIT, see `app/ui/logos/LICENSE.txt`); they are trademarks of their owners. The sample pictures in `app/samples` were made in this app with Qwen Image 2.1, whose license is for non-commercial use. App license: see [LICENSE](LICENSE).

A [Tech Jarves](https://github.com/techjarves) project.
