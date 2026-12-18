package com.company.tool;

import java.nio.file.Path;

/** Stable boundary for a locally approved speech renderer; no provider is enabled in this handoff. */
public interface VoiceRenderProvider {
    VoiceRenderResult render(VoiceRenderRequest request) throws VoiceRenderException;

    record VoiceRenderRequest(String replacementText, Path voiceSample, long targetDurationMs,
                              boolean writtenConsentConfirmed, String consentReference) { }

    record VoiceRenderResult(Path audioFile, long durationMs, int sampleRate,
                             String provider, String modelVersion) { }

    final class VoiceRenderException extends Exception {
        private static final long serialVersionUID = 1L;
        public VoiceRenderException(String message) { super(message); }
        public VoiceRenderException(String message, Throwable cause) { super(message, cause); }
    }
}
