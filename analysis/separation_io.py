"""Keep local audio-separator inputs and stems at their original levels."""

from pathlib import Path

import soundfile as sf


def use_float_output(separator):
    # The pinned MDXC implementation uses this threshold for both the input mix and every
    # output stem. Setting it to 1 would still attenuate valid floating-point samples.
    model = separator.model_instance
    model.normalization_threshold = float("inf")
    model.amplification_threshold = 0.0

    def write_audio(name, source):
        sf.write(Path(model.output_dir) / name, source, model.sample_rate, subtype="FLOAT")

    model.write_audio = write_audio
