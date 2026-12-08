<template>
  <div class="scan">
    <button type="button" class="reg-btn" :data-testid="`${testid}-scan`" @click="open ? stop() : start()">{{ open ? 'Stop scanning' : label }}</button>
    <p v-if="message" class="reg-help" role="status" :data-testid="`${testid}-scan-message`">{{ message }}</p>
    <video v-show="open" ref="video" class="scan-video" muted playsinline aria-label="Camera view for scanning the serial number"></video>
  </div>
</template>

<script setup>
/**
 * Reads a serial number barcode or QR code with the phone camera, using the browser's own
 * BarcodeDetector. Where the browser has none (for example iPhone Safari) the serial is typed in.
 */
import { onBeforeUnmount, ref } from "vue";

const props = defineProps({
  testid: { type: String, required: true },
  label: { type: String, default: "Scan serial" },
  /** Keep the camera on and report every new code, for stock counts. */
  continuous: { type: Boolean, default: false }
});
const emit = defineEmits(["scan"]);

const video = ref(null);
const open = ref(false);
const message = ref("");
let stream = null;
let timer = null;
let run = 0;
const seen = new Set();

function stop() {
  run += 1;
  clearTimeout(timer);
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  open.value = false;
}

async function start() {
  message.value = "";
  if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
    message.value = "This browser cannot scan. Type the serial number instead.";
    return;
  }
  const current = ++run;
  seen.clear();
  try {
    const camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    if (current !== run) { camera.getTracks().forEach((track) => track.stop()); return; }
    stream = camera;
    open.value = true;
    video.value.srcObject = camera;
    await video.value.play();
    const detector = new window.BarcodeDetector();
    const look = async () => {
      if (current !== run) return;
      const codes = await detector.detect(video.value).catch(() => []);
      const value = codes[0]?.rawValue?.trim();
      if (value && !seen.has(value) && current === run) {
        seen.add(value);
        message.value = `Scanned ${value}`;
        emit("scan", value);
        if (!props.continuous) { stop(); return; }
      }
      timer = setTimeout(look, 300);
    };
    void look();
  } catch {
    stop();
    message.value = "The camera could not be opened. Allow camera access, or type the serial number.";
  }
}

onBeforeUnmount(stop);
</script>

<style scoped>
.scan { display: grid; gap: 8px; justify-items: start; }
.scan-video { width: 100%; max-width: 360px; border-radius: var(--acob-radius-md); border: 1px solid var(--acob-line); }
</style>
