import { ANGLES, ANGLE_LABEL } from '@shared/constants';

/** T0 第 1 段占位界面：验证 React 渲染与 @shared 别名可用，后续替换为正式工作台 */
export function App() {
  const angleText = ANGLES.map((angle) => ANGLE_LABEL[angle]).join(' / ');

  return (
    <main
      style={{
        padding: 32,
        color: '#1f2329',
        fontFamily: '"Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif',
      }}
    >
      <h1 style={{ margin: 0, fontSize: 24, fontWeight: 600 }}>服装换装工作台</h1>
      <p style={{ marginTop: 12, color: '#646a73' }}>{angleText}</p>
    </main>
  );
}
