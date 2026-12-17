<script setup>
import { onUnmounted, ref, watch } from 'vue';
import { get } from '../api.js';

const props = defineProps({ fileId: String, fileName: String });
const emit = defineEmits(['ocr']);
const url = ref('');
const error = ref('');
let controller;

async function load() {
  controller?.abort();
  controller = new AbortController();
  const current = controller;
  const previous = url.value;
  url.value = '';
  error.value = '';
  if (previous) URL.revokeObjectURL(previous);
  try {
    const blob = await get(`/files/${props.fileId}`, { raw: true, signal: current.signal });
    if (!current.signal.aborted) url.value = URL.createObjectURL(blob);
  } catch (e) {
    if (!current.signal.aborted) error.value = e.message;
  }
}

watch(() => props.fileId, load, { immediate: true });
onUnmounted(() => {
  controller?.abort();
  if (url.value) URL.revokeObjectURL(url.value);
});
</script>

<template>
  <div class="quote-image">
    <a
      v-if="url"
      :href="url"
      target="_blank"
      rel="noopener"
      :aria-label="fileName || '查看上传图片'"
    >
      <img :src="url" :alt="fileName || '上传的车辆资料'" loading="lazy" />
    </a>
    <span v-else>{{ error || '正在读取图片…' }}</span>
    <small>{{ fileName || '车辆资料' }}</small>
    <button class="text-link" type="button" @click="emit('ocr', fileId)">重新识别</button>
  </div>
</template>
