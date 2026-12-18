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
        <div class="jf-bar__right">
          <span class="td-bar__tag">本地运行 · 无需登录 · 数据不上传</span>
          <a
            class="jf-link"
            href="https://github.com/bobubaby/text-code-diff"
            target="_blank"
            rel="noopener noreferrer"
            title="打开独立项目：文本代码比对"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M5.5 3.5h7v7M12.5 3.5 4 12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            文本代码比对
          </a>
        </div>
      </div>
    </header>

    <main class="td-main">
      <JsonFormatter />
    </main>
  </div>
</template>
