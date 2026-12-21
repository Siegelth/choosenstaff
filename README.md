# 选定之杖 · THE CHOSEN STAFF

一款多人在线协作、以轮值持有者为中心的派对组织工具。

## 功能

- **账户密码身份认证（无 2FA）**：基于远程 Supabase Auth 的用户名 + 密码登录与自助注册，仅系统内置、账号列表不可见的隐藏 `ADMIN` 账号拥有管理员权限；其他账号均为普通成员，不再提供应用内授权角色。支持修改显示昵称与登录密码。
- **随机生成器**：输入任意多组选项随机抽取，也可设定最小值和最大值生成随机整数。
- 成员名册、报名/缺席/待定/实际出席统计，以及校验后的权杖轮值和交接历史；首页会醒目提示活动成员尚未完成的地点或通用投票。
- 活动筹备与归档、成员出席状态、可设截止日期的地点排序投票（Borda 计分）与自定义通用投票（支持单选或多选）；截止日当天仍可投票，次日起对普通成员自动关闭，隐藏管理员仍可操作。
- 消费记录严格分开「实际付款」和「最终承担」：多人可分别垫付；承担默认按实际出席者均摊，持杖者或隐藏管理员可逐笔调整。系统按两类金额计算应收应付，并记录转账与结清状态。
- 仅隐藏管理员可导出或恢复 JSON 完整备份；校验格式版本、群组和快照，可导入旧版 v1 备份，新备份使用 v2 并包含通用投票与账本。
- PWA 安装入口和自动版本更新；共享数据编辑需要在线连接 Supabase。
- 黑白点阵终端视觉与自托管 Fusion Pixel 12px Proportional SC（OFL-1.1）简体中文点阵字体，覆盖界面中文与常用符号并缓存供离线使用；界面动效支持减少动态效果偏好设置。

## 本地开发

```sh
npm install
npm run dev
```

代码检查与生产构建（含 TypeScript 类型检查）：

```sh
npm run lint
npm run build
```

## 在线数据与本地缓存

应用通过 Service Worker 缓存前端资源。

- **身份认证与历史投票数据**存储在远程 Supabase PostgreSQL 独立关系表中；随机生成器在浏览器本地运行，不需要账号绑定或云端投票表。
- **共享业务数据**（群组、成员、轮值、派对与账本）保存在 `shared_app_state` 表中。已登录用户可读；Supabase RPC 按账号权限校验写入，并用 `revision` 比对避免并发编辑时静默覆盖；IndexedDB 仅作为云端数据的本机缓存。断网或云端不可用时应用只读。
- JSON 备份包含格式版本、群组 ID、快照 ID、前一快照 ID 和导出时间，以及成员、交接、派对、地点/通用投票、消费和结算记录。恢复会校验数据结构与金额分摊，并阻止重复导入；旧 v1 备份按无活动记录兼容导入，不同群组的数据不会覆盖已有群组。

## Supabase 配置（上线前必配）

1. **关闭邮箱验证（重要）**：
   本项目采用「用户名 + 密码」登录（内部映射到保留域名邮箱 `<username>@chosenstaff.example.com`），不启用 2FA 与邮件验证。请在 Supabase 控制台进入：
   **Authentication → Providers → Email**，关闭 **Confirm email**（否则注册后无法直接获得会话）。
2. **执行最新数据库脚本**：
   在 Supabase SQL Editor 执行 [`supabase/schema.sql`](./supabase/schema.sql)。脚本幂等可重复执行，会保留已有 `shared_app_state` 数据，同时：
   - 撤销 `anon` 对 `shared_app_state` 的匿名读写权限，改为仅 `authenticated` 可访问；
   - 创建认证与历史投票兼容用的 `public.profiles`、`public.member_account_links`、`public.activity_polls`、`public.activity_poll_options`、`public.activity_poll_votes` 表、触发器、RLS 策略与 RPC；当前轮值不使用成员账号绑定；
   - 限制非持杖普通成员只能修改自己的投票和出席状态；持杖者及隐藏管理员可管理活动、名册和财务；交接权杖仅限当前持杖者或隐藏管理员；隐藏管理员不受权限、投票截止或缺席状态限制；
   - 内置隐藏管理员账号 `admin`（显示名 `ADMIN`），将已有其他管理员降级为普通成员，并由数据库约束保证只有该账号可拥有管理员角色；
   - 为上述表开启 `supabase_realtime` 实时广播。
3. **隐藏管理员（ADMIN）初始化**：
   执行最新 [`supabase/schema.sql`](./supabase/schema.sql) 时会自动创建隐藏管理员账号：
   - 登录用户名：`admin`（忽略大小写），显示名 `ADMIN`；默认初始密码为 `123456789`。
   - 该账号拥有唯一的管理员权限，不会出现在其他用户可读取的账号档案或成员显示名列表中；应用内也已移除角色授权入口。
   - 若数据库中已有其他管理员，脚本会将他们降级为普通成员；数据库约束和 RPC 均禁止再向普通账号授予管理员角色。若旧版本中已有人注册过 `admin` 用户名，该保留账号会被接管为隐藏管理员并重置为上述初始密码；其他原本想使用 `admin` 为登录名的账号会获得系统生成的临时用户名。
   - 默认密码较弱且仅用于首次初始化，**请尽快登录并在「设置 → 当前账号 → 修改密码」中更换**。重复执行脚本不会重置已修改的密码。
   - 隐藏管理员可在「设置 → 账号密码管理」中为任意账号（包括 ADMIN 自己和其他拥有权限的账号）直接设置新密码，无需旧密码；重置其他账号会尝试撤销目标账号现有的刷新会话/会话记录，目标需要用新密码重新登录；重置 ADMIN 自己时当前设备保持登录。依赖 Supabase 默认的 `auth.sessions`、`auth.refresh_tokens` 表及 `extensions.pgcrypto` 扩展。成员（包括 ADMIN）也可在「当前账号 → 修改密码」中验证旧密码后自行修改密码。
   - 隐藏管理员不参与名册成员身份匹配，也不计入持杖者匹配；但它拥有与持杖者等价的全部业务权限（包括交接、编辑/移除当前持杖者和截止后或缺席投票），无需普通账号或额外绑定即可操作。

4. **本地环境变量**：
   复制 `.env.example` 为 `.env.local`，填入项目 URL 和 anon / publishable key：

   ```sh
   VITE_SUPABASE_URL=https://你的项目.supabase.co
   VITE_SUPABASE_ANON_KEY=你的_anon_或_publishable_key
   ```

5. **GitHub Actions Secrets**：
   在仓库 **Settings → Secrets and variables → Actions** 中确认已配置 `VITE_SUPABASE_URL` 与 `VITE_SUPABASE_ANON_KEY`。工作流只在构建时注入这两个公开客户端配置值。**绝不可将 Supabase `service_role` key 放入前端或 GitHub Pages 构建变量。**

## GitHub Pages

GitHub Actions 会在推送到 `main` 分支时自动构建并部署到 Pages：

- 仓库 **Settings → Pages → Build and deployment → Source** 请选择 **GitHub Actions**。
- 当前 [`vite.config.ts`](./vite.config.ts) 使用 `base: process.env.GITHUB_ACTIONS ? '/choosenstaff/' : '/'`；若仓库名称变更或绑定自定义域名（根目录 `/`），请同步调整 `base`。
- Supabase **Authentication → URL Configuration** 中的 **Site URL** 建议填写你的 GitHub Pages 地址（例如 `https://rdr2blackwater.github.io/choosenstaff/`），并在 **Redirect URLs** 中添加对应地址（当前虽为纯密码登录无回调，但规范配置可方便后续扩展找回密码或 2FA）。

## 数据与权限说明

- 所有登录账号可查看共享数据，并可维护自己的显示昵称、验证当前密码后修改登录密码。持杖者和隐藏管理员可编辑活动、候选项、成员名册和财务；隐藏管理员可在非持杖时管理共享数据，并可在「设置 → 账号密码管理」中为任意账号（含 ADMIN 自己）重设登录密码。普通成员只能修改自己的出席状态、地点排序票和通用投票，不能编辑其他人的资料或票数；财务只读。
- 仅当前持杖者或隐藏管理员可在「成员」页按名册顺序交接权杖；隐藏管理员可编辑或移除当前持杖者、调整名册，也可在投票截止后或为缺席成员提交、撤回地点排序票和通用投票。普通持杖者仍须以忽略大小写和首尾空格的登录 `username` 匹配当前持杖者名册名，无需额外绑定。云端共享状态 RPC 对名册、交接和投票权限同样放行隐藏管理员，普通成员的限制保持不变。
- 隐藏管理员账号的唯一性和隐藏性不会因「操作一切」而改变：它仍然只有一个、不向普通账号显示，也不能通过界面授予或创建其他管理员；上述权限不包含把普通账号提升为管理员或删除/重命名隐藏账号本身。
- 完整备份导出与恢复仅隐藏管理员可用。菜单投票旧数据会兼容显示为一个通用投票。
- 当前版本不启用 2FA，请提醒成员不要使用与其他重要服务相同的密码，且不要在此空间保存高度敏感资料。
