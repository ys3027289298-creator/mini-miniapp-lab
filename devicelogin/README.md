# devicelogin

设备登录与会话自检模块。对应线上两处问题：

1. **会话没有绝对上限**。原实现只判断「现在距离首次登录多久」，续期可以无限次，只要用户一直在用，会话就无限延长；换设备后旧设备那条会话也一直有效。现在把上限写成式子：

   ```
   绝对到期 = 首次登录时间 + 绝对上限
   续期后到期 = min(绝对到期, 本次续期时间 + 有效期)
   ```

   无论续期多少次，`expireAt` 都不会越过首次登录算起的绝对到期；到了绝对到期不再续，必须重新登录。旧设备那条会话即使一直有人续，也会在上限到期时失效。

2. **新设备登录不提醒**。原实现只在异地登录时提醒，同一个城市换设备不触发。现在通知的判据是设备标识和城市两个条件取并集：设备没见过就提醒（同城也算），异地登录也提醒（设备见过也算）；首次登录没有历史设备可比，不提醒。

绝对上限的取值由业务对账号安全的容忍度定出，模块只给默认值（`SESSION_MAX_LIFETIME_MS = 90 天`），调用时可以显式传入。上限越短，被盗账号的可用窗口越短，但用户重新登录越频繁；`reloginsPerYear` 用来把某个上限折算成一年要重新登录几次。

## 跑自检

```bash
node --test
```

Node 18+，无第三方依赖。

## 接口

原有契约保持不变：`deviceId(seed)`、`login(sessions, userId, dev, now)`、`renew(session, now, ttl, maxTtl)`、`valid(session, now, ttl)`。

会话与会话上限：

- `SESSION_TTL_MS`：会话有效期，两个月，与线上一致。
- `SESSION_MAX_LIFETIME_MS`：绝对上限默认值，一个季度；业务按安全容忍度改这个值。
- `login(sessions, userId, dev, now, { multiDevice })`：默认一个账号只保留一个活跃会话，新的顶掉旧的（返回 `kicked`）。传 `{ multiDevice: true }` 时允许多台设备并存，只顶掉同一台设备上的旧会话，其它设备的会话由绝对上限兜底到期。
- `renew(session, now, ttl, maxTtl)`：返回新的 `expireAt` 和 `capped`，调用方要把 `expireAt` 回写到会话上，否则续期不生效。已过期的会话不会被延长；续到绝对上限时 `expireAt` 封顶在上限，`capped` 为真。
- `canRenew(session, now, ttl, maxTtl)`：能否续期及原因码，`expired` 或 `max_lifetime`。调用方据此提示用户重新登录。
- `valid(session, now, ttl, maxTtl)`：过期、越过绝对上限、没有会话分别返回 `expired`、`max_lifetime`、`none`。绝对上限按首次登录时间算，不按最近一次续期时间算。

设备与提醒：

- `devicesOf(sessions, userId)`：账号登记过的设备，去重。
- `rememberDevice(knownDevices, dev)`：新设备登录成功后登记，下次不再算新设备。
- `notify(knownDevices, dev, { city, homeCity })`：返回 `{ notify, reason, reasons, newDevice, remote }`。`new_device` 和 `remote_location` 任一成立就提醒；两者同时成立时两个原因都记上。
- `reloginsPerYear(maxTtl)`：把绝对上限折算成一年内需要重新登录的次数，用于取舍。

## 数据模型

会话一行对应一台设备的一条登录态：

```js
{ userId: 'u1', dev: 'd1', at: 首次登录时间, expireAt: 最近一次续期后的到期时间 }
// at 不随续期变化，绝对上限始终按它算
// expireAt 由 renew 返回后回写；没有 expireAt 时按 at + ttl 判断
```

账号设备表（用于判断新设备）：一行一个账号见过的设备标识，`devicesOf` 和 `rememberDevice` 负责维护。
