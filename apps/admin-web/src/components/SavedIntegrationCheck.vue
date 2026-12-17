<script setup>
import { ref, watch, onBeforeUnmount } from 'vue';
import { post, session } from '../api.js';
import { createIntegrationCheck } from '../integration-check.js';
const props = defineProps({ kind: String, dirty: Boolean, disabled: Boolean, accountId: String });
const testing = ref(false), result = ref(null);
const checker = createIntegrationCheck(props.kind, {
  context: () => ({ token: session()?.token, allowed: !props.dirty && !props.disabled }),
  confirm: text => window.confirm(text),
  post,
  setBusy: value => { testing.value = value; },
  show: value => { result.value = value; },
});
watch(() => [props.dirty, props.disabled, props.accountId], checker.invalidate, { flush: 'sync' });
onBeforeUnmount(checker.dispose);
</script>
<template>
  <div class="saved-config-check">
    <button class="button" type="button" :disabled="testing || dirty || disabled" @click="checker.run">
      {{ testing ? '正在测试…' : '测试已保存配置' }}
    </button>
    <small v-if="dirty">请先保存本项修改，再测试。</small>
    <small v-else>仅发送{{ kind === 'ai' ? '测试文本' : '测试图' }}，可能产生一次调用费用。</small>
    <span v-if="result" role="status" class="badge" :class="result.status === 'VERIFIED' ? 'green' : 'amber'">{{ result.text }}</span>
  </div>
</template>
<style scoped>
.saved-config-check { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.saved-config-check small { color: var(--muted); }
.saved-config-check [role="status"] { white-space: normal; }
</style>
