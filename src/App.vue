<script setup>
import JsonFormatter from './components/JsonFormatter.vue'
</script>

<template>
  <div class="td-app">
    <header class="td-bar">
      <div class="td-bar__inner">
        <div class="td-brand">
          <span class="jf-mark" aria-hidden="true">{}</span>
          <span class="td-brand__text">
            <b>JSON 格式化</b>
            <em>JSON Studio</em>
          </span>
        </div>
        <span class="td-bar__tag">本地运行 · 无需登录 · 数据不上传</span>
      </div>
    </header>

    <main class="td-main">
      <JsonFormatter />
    </main>
  </div>
</template>
