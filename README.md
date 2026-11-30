### Ms Calendar

A custom calendar app for managing events and schedules.

### Installation

You can install this app using the [bench](https://github.com/frappe/bench) CLI:

```bash
cd $PATH_TO_YOUR_BENCH
bench get-app $URL_OF_THIS_REPO --branch develop
bench install-app ms_calendar
```

### Release flow (UAT first, then live)

| Branch | Deploys to |
|---|---|
| `Develop-UAT` | UAT site |
| `Develop-live` | Live site |

1. Push your commits to `Develop-UAT` and deploy the UAT bench.
2. Test on UAT.
3. When it works, open a pull request `Develop-UAT` → `Develop-live`, merge it, and deploy the live bench.

Never push directly to `Develop-live`.

### Contributing

This app uses `pre-commit` for code formatting and linting. Please [install pre-commit](https://pre-commit.com/#installation) and enable it for this repository:

```bash
cd apps/ms_calendar
pre-commit install
```

Pre-commit is configured to use the following tools for checking and formatting your code:

- ruff
- eslint
- prettier
- pyupgrade

### License

mit
