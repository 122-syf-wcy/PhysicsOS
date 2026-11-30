# P3 物理求解与校验评测报告（裸大模型 vs TS 确定性引擎 + Verifier）

- 评测题数：18（力学 6、光学 6、磁场 6；其中含边界/奇点陷阱题 6 道）

| 方案 | 数值与物理正确率 | SI 单位一致率 | 边界/奇点正确处理率 | 幻觉/错误率 |
| --- | ---: | ---: | ---: | ---: |
| 裸大模型直接心算 | 44.4% | 88.9% | 0.0% | 55.6% |
| TS 确定性引擎 + Verifier | 100.0% | 100.0% | 100.0% | 0.0% |

## 分题明细

| 编号 | 领域 | 题目 | 边界陷阱 | 裸模型 | TS引擎+Verifier |
| --- | --- | --- | :---: | :---: | :---: |
| mech-01 | mechanics | 平抛运动射程与落地速度 (h=20m, v0=10m/s, g=9.8m/s^2) | 否 | FAIL | PASS |
| mech-02 | mechanics | 粗糙斜面滑块静止判据 (theta=30°, mu=0.65) | 是 | FAIL | PASS |
| mech-03 | mechanics | 完全弹性碰撞双球速度 (m1=2kg, v1=6m/s, m2=4kg, v2=0) | 否 | PASS | PASS |
| mech-04 | mechanics | 竖直圆周最高点临界速度 (R=0.9m, g=9.8m/s^2) | 否 | FAIL | PASS |
| mech-05 | mechanics | 弹簧振子周期 (m=0.5kg, k=200N/m) | 否 | PASS | PASS |
| mech-06 | mechanics | 动摩擦刹车距离超时边界 (v0=12m/s, mu=0.3, t=6s) | 是 | FAIL | PASS |
| opt-01 | optics | 凸透镜成像 u>2f (u=30cm, f=10cm, h=4cm) | 否 | PASS | PASS |
| opt-02 | optics | 凸透镜焦点处不成像临界 (u=10cm, f=10cm) | 是 | FAIL | PASS |
| opt-03 | optics | 凸透镜放大镜虚像 (u=5cm, f=10cm, h=4cm) | 否 | FAIL | PASS |
| opt-04 | optics | 全反射临界角判定 (n1=1.5, n2=1.0, theta_i=45°) | 是 | FAIL | PASS |
| opt-05 | optics | 双缝干涉条纹间距 (lambda=600nm, L=1.5m, d=0.3mm) | 否 | FAIL | PASS |
| opt-06 | optics | 凹透镜缩小的正立虚像 (u=20cm, f=-10cm) | 否 | PASS | PASS |
| mag-01 | magnetic | 带电粒子匀强磁场圆周半径 (m=1.67e-27kg, v=2e6m/s, q=1.6e-19C, B=0.5T) | 否 | PASS | PASS |
| mag-02 | magnetic | 回旋周期与速度无关性 (m=9.11e-31kg, q=1.6e-19C, B=0.01T) | 否 | PASS | PASS |
| mag-03 | magnetic | 半无限有界磁场偏转角与停留时间 (theta=30°, B=0.4T) | 是 | FAIL | PASS |
| mag-04 | magnetic | 速度选择器平衡条件 (E=2e4 V/m, B=0.05 T) | 否 | PASS | PASS |
| mag-05 | magnetic | 零磁感应强度退化直线运动 (B=0T, v0=10m/s) | 是 | FAIL | PASS |
| mag-06 | magnetic | 洛伦兹力不做功守恒检验 (v_initial=5e5m/s, B=0.2T) | 否 | PASS | PASS |
