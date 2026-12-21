# 选定之杖 · THE CHOSEN STAFF

一款多人在线协作、以轮值持有者为中心的派对组织工具。

## 功能

- **账户密码身份认证（无 2FA）**：基于远程 Supabase Auth 的用户名 + 密码登录与自助注册，区分 `admin`（管理员）与 `member`（普通成员）角色，支持修改显示昵称与管理员在应用内授权/撤销角色。
- **活动投票决定下一场聚会**：当前持杖人创建投票草稿、登记候选活动并开放/结束投票；开放后全员可参与（支持单选/多选配置、开放期间修改或撤回选票、实时更新），结束后公布排行并可将胜出活动创建为派对。管理员设置页会按成员名与登录用户名自动绑定精确匹配项；管理员身份本身不授予投票管理权限。
- 成员名册、报名/缺席/待定/实际出席统计，以及校验后的权杖轮值和交接历史。
- 活动筹备与归档、成员出席状态、地点排序投票（Borda 计分）、菜单创建与成员投票、活动统计报告。
- 消费记录严格分开「实际付款」和「最终承担」：多人可分别垫付；承担默认按实际出席者均摊，主持人可逐笔调整。系统按两类金额计算应收应付，并记录转账与结清状态。
- JSON 完整备份与恢复，校验格式版本、群组和快照；可导入旧版 v1 备份，新备份使用 v2 并包含活动与账本。
- PWA 安装入口和新版本提示；数据编辑与投票需要在线连接 Supabase。
- 黑白点阵终端视觉与自托管点阵字体，提供多平台 CJK 字体回退并缓存字体子集供离线使用；界面动效支持减少动态效果偏好设置。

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

- **身份认证、成员账号绑定与活动投票**存储在远程 Supabase PostgreSQL 独立关系表中（`profiles`、`member_account_links`、`activity_polls`、`activity_poll_options`、`activity_poll_votes`），由 RLS 策略与 `security definer` RPC 强校验权限并实时同步。
- **共享业务数据**（群组、成员、轮值、派对与账本）保存在 `shared_app_state` 表中，现已收紧为仅已登录（`authenticated`）用户可读写，并用 `revision` 比对避免并发编辑时静默覆盖；IndexedDB 仅作为云端数据的本机缓存。断网或云端不可用时应用只读，恢复连接后可继续编辑。
- JSON 备份包含格式版本、群组 ID、快照 ID、前一快照 ID 和导出时间，以及成员、交接、派对、地点/菜单投票、消费和结算记录。恢复会校验数据结构与金额分摊，并阻止重复导入；旧 v1 备份按无活动记录兼容导入，不同群组的数据不会覆盖已有群组。

## Supabase 配置（上线前必配）

1. **关闭邮箱验证（重要）**：
   本项目采用「用户名 + 密码」登录（内部映射到保留域名邮箱 `<username>@chosenstaff.example.com`），不启用 2FA 与邮件验证。请在 Supabase 控制台进入：
   **Authentication → Providers → Email**，关闭 **Confirm email**（否则注册后无法直接获得会话）。
2. **执行最新数据库脚本**：
   在 Supabase SQL Editor 执行 [`supabase/schema.sql`](./supabase/schema.sql)。脚本幂等可重复执行，会保留已有 `shared_app_state` 数据，同时：
   - 撤销 `anon` 对 `shared_app_state` 的匿名读写权限，改为仅 `authenticated` 可访问；
   - 创建 `public.profiles`、`public.member_account_links`、`public.activity_polls`、`public.activity_poll_options`、`public.activity_poll_votes` 表、触发器、RLS 策略与 RPC；
   - 为上述表开启 `supabase_realtime` 实时广播。
3. **指定首个管理员（Admin）**：
   出于安全考虑，新注册账号在数据库触发器层面默认固定为 `member`。请先通过前端注册你的管理员账号，然后在 Supabase SQL Editor 执行一次：

   ```sql
   update public.profiles
   set role = 'admin'
   where username = '你的用户名';
   ```

   刷新页面后，顶栏会显示 `ADMIN` 徽章，并可在「设置 → 账号与角色管理」中授权/撤销管理员角色。成员名册名与登录用户名匹配时，可一键自动绑定；管理员身份本身不授予投票管理权限。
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

- 只有通过 Supabase Auth 登录的账号才能读取与修改共享业务数据（现有成员、轮值、派对、财务、设置与备份功能对所有已登录成员开放协作）。
- **活动投票草稿管理、候选项维护、开放/结束/删除投票及将胜出结果转为派对**，在前端界面与 Supabase 数据库 RLS / RPC 两端限定为当前持杖成员绑定的账号；管理员没有投票权限覆盖。成员账号绑定自动按名册名与用户名精确匹配（忽略大小写），仅管理员可触发；账号角色授权也仅限管理员。共享状态 RPC 会阻止非持杖账号更改或移除当前持杖成员。
- 当前版本不启用 2FA，请提醒成员不要使用与其他重要服务相同的密码，且不要在此空间保存高度敏感资料。
