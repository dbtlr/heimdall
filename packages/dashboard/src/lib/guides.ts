// The Heimdall guides a full-page state points to, in the public repository.
// They open the default branch: release tags lag the version the dashboard
// reports, so a tagged address can miss.
const GUIDES = 'https://github.com/dbtlr/heimdall/blob/main/docs';

export const GUIDE = {
  // What to check when the dashboard cannot read the Hub's database.
  dashboardRead: `${GUIDES}/troubleshooting/README.md#the-dashboard-cannot-read-the-database`,
  // What to check when a paired System sends no readings.
  noReadings: `${GUIDES}/troubleshooting/README.md#the-dashboard-has-no-new-readings`,
  // Pairing a System, for a fleet with none.
  pair: `${GUIDES}/collectors/pair.md`,
} as const;
