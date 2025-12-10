import tkinter as tk
from tkinter import messagebox, ttk
import threading
import logging
import base64
import time
import config
from hardware import audio_io, gpio_controller
import api_client

logger = logging.getLogger(__name__)

class MimixApp:
    def __init__(self, root):
        self.root = root
        self.root.title(config.WINDOW_TITLE)
        self.root.geometry("800x480")
        if config.FULLSCREEN:
            self.root.attributes('-fullscreen', True)
            self.root.bind("<Escape>", lambda e: self.root.attributes("-fullscreen", False))

        self.root.configure(bg=config.COLOR_BG)

        self.source_lang = tk.StringVar(value=config.DEFAULT_SOURCE_LANG)
        self.target_lang = tk.StringVar(value=config.DEFAULT_TARGET_LANG)
        self.selected_mode = tk.StringVar(value="external_mic")
        self.is_processing = False

        self._setup_ui()
        self._detect_devices_on_startup()

    def _setup_ui(self):
        header = tk.Frame(self.root, bg=config.COLOR_BG)
        header.pack(pady=10)
        tk.Label(header, text=config.WINDOW_TITLE, font=(config.FONT_FAMILY, 24, "bold"), 
                 bg=config.COLOR_BG, fg=config.COLOR_ACCENT).pack()
        tk.Label(header, text="LIVE TRANSLATION SYSTEM", font=(config.FONT_FAMILY, 12), 
                 bg=config.COLOR_BG, fg=config.COLOR_TEXT).pack()

        content_frame = tk.Frame(self.root, bg=config.COLOR_BG)
        content_frame.pack(fill="both", expand=True, padx=20, pady=10)

        left_panel = tk.Frame(content_frame, bg=config.COLOR_BG, width=320)
        left_panel.pack(side="left", fill="y", padx=(0, 20))

        tk.Label(left_panel, text="SOURCE LANGUAGE", font=(config.FONT_FAMILY, 10, "bold"), 
                 bg=config.COLOR_BG, fg=config.COLOR_PROCESSING).pack(anchor="w", pady=(0, 5))
        source_combo = ttk.Combobox(left_panel, textvariable=self.source_lang, 
                                     values=list(config.SUPPORTED_LANGUAGES.keys()), width=20)
        source_combo.pack(anchor="w", pady=(0, 15))

        tk.Label(left_panel, text="TARGET LANGUAGE", font=(config.FONT_FAMILY, 10, "bold"), 
                 bg=config.COLOR_BG, fg=config.COLOR_SUCCESS).pack(anchor="w", pady=(0, 5))
        target_combo = ttk.Combobox(left_panel, textvariable=self.target_lang, 
                                     values=list(config.SUPPORTED_LANGUAGES.keys()), width=20)
        target_combo.pack(anchor="w", pady=(0, 15))

        tk.Label(left_panel, text="AUDIO SOURCE", font=(config.FONT_FAMILY, 10, "bold"), 
                 bg=config.COLOR_BG, fg=config.COLOR_PROCESSING).pack(anchor="w", pady=(0, 5))
        
        rb_style = {"bg": config.COLOR_BG, "fg": config.COLOR_TEXT, "font": (config.FONT_FAMILY, 11), 
                    "selectcolor": config.COLOR_PRIMARY, "activebackground": config.COLOR_BG, 
                    "activeforeground": config.COLOR_TEXT}
        
        tk.Radiobutton(left_panel, text="External Device (HDMI/Aux)", 
                       variable=self.selected_mode, value="external_device", **rb_style).pack(anchor="w", pady=3)
        tk.Radiobutton(left_panel, text="External Microphone (USB)", 
                       variable=self.selected_mode, value="external_mic", **rb_style).pack(anchor="w", pady=3)

        self.btn_translate = tk.Button(left_panel, text=f"START TRANSLATION ({config.RECORD_DURATION}s)", 
                                       command=self.start_translation_thread, 
                                       font=(config.FONT_FAMILY, 14, "bold"), 
                                       bg=config.COLOR_ACCENT, fg=config.COLOR_TEXT, 
                                       height=3, width=25, relief="flat")
        self.btn_translate.pack(pady=25)

        right_panel = tk.Frame(content_frame, bg=config.COLOR_BG)
        right_panel.pack(side="right", fill="both", expand=True)

        tk.Label(right_panel, text="TRANSCRIPT", font=(config.FONT_FAMILY, 10, "bold"), 
                 bg=config.COLOR_BG, fg=config.COLOR_PROCESSING).pack(anchor="w")
        self.lbl_transcript = tk.Label(right_panel, text="Waiting for audio...", 
                                       font=(config.FONT_FAMILY, 14), bg=config.COLOR_PRIMARY, 
                                       fg=config.COLOR_TEXT, wraplength=420, justify="left", 
                                       height=3, width=38, anchor="nw", padx=10, pady=10)
        self.lbl_transcript.pack(fill="x", pady=(5, 15))

        tk.Label(right_panel, text="TRANSLATION", font=(config.FONT_FAMILY, 10, "bold"), 
                 bg=config.COLOR_BG, fg=config.COLOR_SUCCESS).pack(anchor="w")
        self.lbl_translation = tk.Label(right_panel, text="...", 
                                        font=(config.FONT_FAMILY, 16, "bold"), bg=config.COLOR_PRIMARY, 
                                        fg=config.COLOR_SUCCESS, wraplength=420, justify="left", 
                                        height=3, width=38, anchor="nw", padx=10, pady=10)
        self.lbl_translation.pack(fill="x", pady=(5, 10))

        log_frame = tk.Frame(self.root, bg="black", height=100, relief="sunken", bd=1)
        log_frame.pack(fill="x", side="bottom", padx=20, pady=15)
        log_frame.pack_propagate(False)

        tk.Label(log_frame, text="MIMIX OS KERNEL v4.2.0 - SYSTEM LOG", 
                 font=("Courier", 8, "bold"), bg="black", fg="#666666", anchor="w").pack(fill="x", padx=5, pady=2)
        
        self.log_widget = tk.Text(log_frame, bg="black", fg=config.COLOR_SUCCESS, 
                                  font=("Courier", 9), relief="flat", highlightthickness=0)
        self.log_widget.pack(fill="both", expand=True, padx=5, pady=2)
        self.log_widget.config(state="disabled")

        tk.Button(self.root, text="X", command=self.root.destroy, 
                  bg=config.COLOR_RECORDING, fg="white", font=("bold"), width=3).place(x=760, y=10)

    def log(self, message, level="INFO"):
        timestamp = time.strftime("%H:%M:%S")
        formatted_msg = f"[{timestamp}] [{level}] {message}\n"
        
        def _update_log():
            self.log_widget.config(state="normal")
            self.log_widget.insert("end", formatted_msg)
            self.log_widget.see("end")
            self.log_widget.config(state="disabled")
            
        self.root.after(0, _update_log)

    def _detect_devices_on_startup(self):
        self.log("Initializing audio subsystem...", "KERNEL")
        self.log(f"Server: {config.SERVER_URL}", "NETWORK")
        devices = audio_io.list_input_devices()
        dev_names = [d['name'] for d in devices]
        
        if dev_names:
            self.log(f"Detected {len(dev_names)} audio devices.", "HARDWARE")
            for name in dev_names[:3]:
                self.log(f"  > {name}", "DEVICE")
        else:
            self.log("No audio devices found!", "WARN")

    def start_translation_thread(self):
        if self.is_processing:
            return
        threading.Thread(target=self.run_translation_flow, daemon=True).start()

    def run_translation_flow(self):
        self.is_processing = True
        self.btn_translate.config(state="disabled", text="RECORDING...", bg=config.COLOR_RECORDING)
        self.lbl_transcript.config(text="Listening...", fg=config.COLOR_TEXT)
        self.lbl_translation.config(text="...")
        
        gpio_controller.set_recording(True)
        self.log("Starting capture sequence...", "PROCESS")
        
        try:
            mode = self.selected_mode.get()
            audio_bytes = None
            
            self.log(f"Recording {config.RECORD_DURATION}s from {mode.upper()}", "AUDIO")
            
            if mode == "external_device":
                audio_bytes = audio_io.record_chunk_from_external_device(config.RECORD_DURATION)
            else:
                audio_bytes = audio_io.record_chunk_from_external_mic(config.RECORD_DURATION)
            
            self.log(f"Captured {len(audio_bytes)} bytes", "DRIVER")
            
            gpio_controller.set_recording(False)
            gpio_controller.set_processing(True)
            
            self.update_ui_text(self.btn_translate, text="TRANSLATING...", bg=config.COLOR_PROCESSING)
            self.log("Sending to AI server...", "NETWORK")
            
            result = api_client.send_live_translation_request(
                audio_bytes, 
                source_lang=self.source_lang.get(), 
                target_lang=self.target_lang.get()
            )
            
            transcript = result.get("transcript", "")
            translated_text = result.get("translated_text", "")
            audio_b64 = result.get("audio_base64", "")
            
            self.log(f"Received: '{transcript[:50]}...'", "AI_RESP")
            self.update_ui_labels(transcript, translated_text)
            
            if audio_b64:
                self.log("Playing audio response...", "AUDIO_OUT")
                wav_bytes = base64.b64decode(audio_b64)
                self.update_ui_text(self.btn_translate, text="PLAYING...", bg=config.COLOR_SUCCESS)
                audio_io.play_wav_bytes(wav_bytes)
                self.log("Playback complete.", "SUCCESS")
            else:
                self.log("No audio in response.", "WARN")
                
        except Exception as e:
            self.log(f"Error: {e}", "ERROR")
            self.show_error(str(e))
            
        finally:
            self.is_processing = False
            gpio_controller.set_recording(False)
            gpio_controller.set_processing(False)
            self.update_ui_text(self.btn_translate, state="normal", 
                               text=f"START TRANSLATION ({config.RECORD_DURATION}s)", 
                               bg=config.COLOR_ACCENT, fg=config.COLOR_TEXT)
            self.log("Ready.", "IDLE")

    def update_ui_text(self, widget, **kwargs):
        self.root.after(0, lambda: widget.config(**kwargs))

    def update_ui_labels(self, transcript, translation):
        self.root.after(0, lambda: self._update_labels_impl(transcript, translation))
        
    def _update_labels_impl(self, transcript, translation):
        self.lbl_transcript.config(text=transcript)
        self.lbl_translation.config(text=translation)

    def show_error(self, message):
        self.root.after(0, lambda: messagebox.showerror("Error", message))
