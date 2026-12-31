## With and without trust

| | Trusted | Not trusted |
| --- | --- | --- |
| Completion, navigation, diagnostics | ✅ | ✅ |
| Exact routes (`debug:router`) | ✅ | static analysis |
| **Symfony: Refresh index** warms up the cache | ✅ | – |

To trust the folder but keep the console from running at startup, turn off `symfony.runConsoleOnStartup`.
