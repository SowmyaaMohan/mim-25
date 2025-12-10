import sounddevice as sd
import soundfile as sf
import numpy as np
import io
import logging
from typing import Optional, List, Dict
import sys
sys.path.insert(0, '..')
import config

logger = logging.getLogger(__name__)

def list_input_devices() -> List[Dict]:
    devices = []
    try:
        device_list = sd.query_devices()
        for i, dev in enumerate(device_list):
            if dev['max_input_channels'] > 0:
                devices.append({
                    "index": i,
                    "name": dev['name'],
                    "hostapi": dev['hostapi']
                })
        logger.info(f"Listed {len(devices)} input devices.")
    except Exception as e:
        logger.error(f"Error listing devices: {e}")
    return devices

def get_device_index_by_hint(hint: str) -> Optional[int]:
    devices = list_input_devices()
    for dev in devices:
        if hint.lower() in dev['name'].lower():
            logger.info(f"Found device for hint '{hint}': {dev['name']} (Index {dev['index']})")
            return dev['index']
    logger.warning(f"No device found matching hint '{hint}'")
    return None

def _record_chunk(duration_seconds: float, device_index: int) -> bytes:
    if device_index is None:
        raise ValueError("Invalid device index (None)")

    logger.info(f"Recording {duration_seconds}s from device index {device_index}...")
    
    try:
        recording = sd.rec(
            int(duration_seconds * config.SAMPLE_RATE),
            samplerate=config.SAMPLE_RATE,
            channels=1,
            dtype='float32',
            device=device_index
        )
        sd.wait()
        
        virtual_file = io.BytesIO()
        sf.write(virtual_file, recording, config.SAMPLE_RATE, format='WAV', subtype='PCM_16')
        wav_bytes = virtual_file.getvalue()
        
        logger.info(f"Recording complete. Size: {len(wav_bytes)} bytes")
        return wav_bytes
        
    except Exception as e:
        logger.error(f"Error recording audio: {e}")
        raise e

def record_chunk_from_external_device(duration_seconds: float) -> bytes:
    idx = get_device_index_by_hint(config.EXTERNAL_DEVICE_INPUT_NAME_HINT)
    if idx is None:
        msg = f"External Audio Device (Hint: '{config.EXTERNAL_DEVICE_INPUT_NAME_HINT}') not found."
        logger.error(msg)
        raise RuntimeError(msg)
    return _record_chunk(duration_seconds, idx)

def record_chunk_from_external_mic(duration_seconds: float) -> bytes:
    idx = get_device_index_by_hint(config.EXTERNAL_MIC_INPUT_NAME_HINT)
    if idx is None:
        idx = sd.default.device[0]
        logger.warning(f"Mic hint not found, using default device {idx}")
    return _record_chunk(duration_seconds, idx)

def play_wav_bytes(wav_bytes: bytes) -> None:
    try:
        logger.info("Playing back audio...")
        virtual_file = io.BytesIO(wav_bytes)
        data, fs = sf.read(virtual_file)
        sd.play(data, fs)
        sd.wait()
        logger.info("Playback complete.")
    except Exception as e:
        logger.error(f"Error playing audio: {e}")
