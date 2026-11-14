import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi } from './api';
import { App } from './App';

if (!window.studioBridge) {
  throw new Error('界面初始化失败：预加载脚本没有注入 studioBridge，请检查 src/preload/index.ts 与窗口的 preload 设置。');
}
window.api = createApi(window.studioBridge);

const container = document.getElementById('root');
if (!container) {
  throw new Error('界面挂载失败：index.html 中缺少 #root 节点，请检查 src/renderer/index.html。');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
