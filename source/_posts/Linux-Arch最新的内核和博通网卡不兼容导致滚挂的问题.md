---
title: Linux-Arch最新的内核和博通网卡不兼容导致滚挂的问题
date: 2026-12-16 11:00:00
tags:
  - Linux
categories:
  - Linux
excerpt: 最新的patch2内核解决了这个问题，不过对于带有闭源网卡的设备也可以保留这个内核
---

首先就是更新了然后在过了第一个luks的解锁引导的密码之后，过了第二个密码，在第三个进入系统的密码（不属于DMS那个界面应该）的时候，弹出输入框，瞬间崩溃

大概类似于这样

![ppm42t00-i54pmg0-2026-12-13-21-54-42](/img/ppm42t00-i54pmg0-2026-12-13-21-54-42.png)

![ppm42t00-i59pmg0-2026-12-13-21-59-42](/img/ppm42t00-i59pmg0-2026-12-13-21-59-42.png)

gayhub上面几乎有一样的类似的网卡报错

https://github.com/omacom/omarchy/discussions/6401?utm_source=chatgpt.com
-
https://github.com/omacom/omarchy/issues/11859?utm_source=chatgpt.com

```bash
memcpy: detected field-spanning write
WARNING: src/wl/sys/wl_cfg80211_hybrid.c:3139

Comm: wl_event_handle

Call Trace:
 wl_inform_single_bss+0x2ef/0x470 [wl]
 wl_notify_scan_status+0x12d/0x290 [wl]
 wl_event_handler+0x7a/0x170 [wl]
```

然后就是导致这个网卡卡了

**修复**

可以先 进系统尝试修复

先尝试进系统进系统可以尝试设置GRUB

给Linux这一行写

```Bash
module_blacklist=wl
#实际上我这里还写了其他东西
sysrq_always_enabled systemd.unit=multi-user.target loglevel=7 module_blacklist=wl
```

~~等等我改了驱动要重启一下电脑~~