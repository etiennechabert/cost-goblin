// The words of costgoblin.com's plugin pages (docs/plugins/), one entry per
// plugin of packages/core/src/plugins/manifest.ts. The manifest gives each
// page its name, its default, what it needs and which billing sources can
// feed it; this file gives what a reader searching
// for the problem needs to read. plugin-pages.mjs renders both, and
// scripts/ci/site-plugin-pages.test.mjs fails when a plugin has no entry here,
// when an entry's AI tools aren't the ones its plugin registers, or when it
// names a screenshot that doesn't exist.
//
// Strings are HTML: use entities for typographic characters.

/** @typedef {{ src: string, alt: string, width: number, height: number }} Shot */
/** @typedef {{
 *   title: string,
 *   metaDescription: string,
 *   headline: string,
 *   lede: string,
 *   shots: Shot[],
 *   questions: string[],
 *   how: string[],
 *   tools: string[],
 *   related: string[],
 *   anchors: string[],
 * }} PluginPageContent */

/** `anchors`: the home page's old feature anchors (#feature-…) that now land
 *  on this plugin's card in its plugin grid, so links already shared keep
 *  working. */
/** @type {Record<string, PluginPageContent>} */
export const PLUGIN_PAGES = {
  dashboards: {
    title: 'Cloud cost dashboards that run on your laptop',
    metaDescription: 'Build cloud cost dashboards for AWS and Google Cloud from stacked bars, pies, tables and summary cards. Free, open source, and your billing data stays local.',
    headline: 'Cloud cost dashboards, built from your own billing data',
    lede: 'Dashboards is where CostGoblin opens: a set of ready-made dashboards that each answer one question about your bill, and as many of your own as you want, built from a library of widgets. Every widget reads the same local copy of your billing data, so a filter or a date change redraws the page in milliseconds.',
    shots: [
      { src: 'cost-overview.png', alt: 'CostGoblin cost overview dashboard showing total cost, daily spend by service, and account, region and service breakdowns', width: 1440, height: 900 },
      { src: 'views.png', alt: 'CostGoblin view builder showing configurable dashboard with summary, chart, and table widgets', width: 1440, height: 900 },
    ],
    questions: [
      'What did we spend this month, and on what?',
      'Which accounts, regions or teams cost the most?',
      'How does each service move day by day?',
      'What does one team&rsquo;s spend look like on its own page?',
    ],
    how: [
      'A dashboard is a grid of widgets: summary cards, stacked bars over time, pie charts and tables, grouped by any dimension you have set up, from the service and the account to a team tag cleaned up with aliases. Drag a widget to move it, resize it, and group widgets together.',
      'Filters apply to the whole dashboard, and the date range picker works on every widget at once. Other plugins add widgets of their own: Forecast adds a month-end burndown, and Baselines shows how a cost sits against its normal range.',
      'Dashboards are plain YAML. Export one to share it with a colleague, or keep your team&rsquo;s dashboards in a git repository next to the rest of your configuration.',
    ],
    tools: [],
    related: ['explorer', 'forecast', 'trends'],
    anchors: ['feature-overview', 'feature-views'],
  },

  explorer: {
    title: 'Explore cloud billing line items with FOCUS 1.2 data',
    metaDescription: 'Filter, sort and group the raw FOCUS 1.2 line items of your AWS, Google Cloud or Azure bill on your own machine. Find what is behind any total in seconds.',
    headline: 'Every line item behind every total',
    lede: 'Explorer is the raw view: the FOCUS&nbsp;1.2 line items of your bill, filtered, sorted and grouped however you need. When a dashboard total looks wrong, this is where you find the rows that make it up.',
    shots: [
      { src: 'explorer.png', alt: 'CostGoblin explorer view showing filterable data table with daily cost bar chart', width: 1440, height: 900 },
    ],
    questions: [
      'Which resources make up this service&rsquo;s cost?',
      'What exactly was charged on the day the bill jumped?',
      'Which usage types and pricing units does an account pay for?',
      'What do the newest days look like, before they are final?',
    ],
    how: [
      'Explorer queries the billing files CostGoblin keeps on your disk, with DuckDB. Filter on any column or dimension, group by several columns at once, and see the daily totals of what you selected above the table. Thousands of rows come back in milliseconds, because nothing leaves your machine.',
      'It follows your cost scope by default, the same exclusions and cost metric the rest of the app uses, and stops at the days your provider has finished billing. Switch the cost scope off to see every row as billed, including the newest days.',
      'Click any cell to drill deeper into the rows behind it.',
    ],
    tools: ['explore_data'],
    related: ['dashboards', 'tags', 'trends'],
    anchors: ['feature-explorer'],
  },

  trends: {
    title: 'Find what is driving your cloud bill up or down',
    metaDescription: 'Compare two periods of AWS or Google Cloud spend and see which services, accounts and teams grew or shrank the most. Free, local, open source.',
    headline: 'What grew, and what shrank',
    lede: 'Trends compares two periods and ranks every service, account, team or tag value by how much its cost moved. Increases and savings sit on one bubble chart, sized by what each one costs now.',
    shots: [
      { src: 'trends.png', alt: 'CostGoblin trends view with bubble chart showing period-over-period cost increases and savings by service', width: 1440, height: 900 },
    ],
    questions: [
      'Why is this month more expensive than last month?',
      'Which team&rsquo;s spend grew the fastest this quarter?',
      'Where did the savings from last sprint&rsquo;s cleanup show up?',
      'What started costing money this month that cost nothing before?',
    ],
    how: [
      'Pick a period and the dimension to compare by. Trends sets the period before it of the same length beside it and works out each value&rsquo;s change in money and in percent. New spend counts too: a value that cost nothing in the earlier period shows up as new rather than as an infinite percentage.',
      'Filter out the noise with a minimum change in money or in percent, then drill into any value.',
    ],
    tools: ['query_trends'],
    related: ['digest', 'baselines', 'explorer'],
    anchors: ['feature-trends'],
  },

  digest: {
    title: 'Spot unusual cloud spend after every sync',
    metaDescription: 'CostGoblin checks every service, account, team and tag for days that cost far more or less than usual, and notifies you after each sync. No thresholds to set.',
    headline: 'What changed in your bill this week?',
    lede: 'Digest is the page to read on Monday morning. After each sync it checks every service, account, team and tag for days that cost far more or less than usual, ranks the biggest movers, and sends a desktop notification when it finds new ones.',
    shots: [
      { src: 'digest.png', alt: 'CostGoblin digest for one week: the week&rsquo;s total against the week before, and a list of unusual days by account, team and product, each with a sparkline, what it cost and what it usually costs', width: 1440, height: 900 },
    ],
    questions: [
      'Did anything unusual happen to our cloud spend this week?',
      'Which account or team had a day far off its normal cost?',
      'How does this week compare with the week before?',
      'Did the cost drop we expected actually happen?',
    ],
    how: [
      'Each value&rsquo;s day is compared with its own usual cost: the same weekday in the weeks before, and the week just before. A day counts as unusual only when it is off both ways, so a team that always spends a lot is not flagged for being big, a quiet weekend is not flagged for being a weekend, and a small service that suddenly triples is. There are no thresholds to set up.',
      'Step through the weeks or the months. Each unusual day comes with a sparkline of the weeks around it, what it cost and what it usually costs, and a sync that finds new unusual spend sends a desktop notification.',
    ],
    tools: [],
    related: ['trends', 'baselines', 'budgets'],
    anchors: ['feature-digest'],
  },

  forecast: {
    title: 'Forecast this month&rsquo;s cloud bill',
    metaDescription: 'See where this month&rsquo;s AWS or Google Cloud spend will land, with a likely range, from your own billing data. Free and open source, and it runs locally.',
    headline: 'Where this month&rsquo;s spend is heading',
    lede: 'Forecast projects the rest of the month from what you have spent so far and your recent daily run rate, and gives a likely range around it. Any date range that ends in the future gets a forecast, and a dashboard can show it as a burndown.',
    shots: [
      { src: 'budgets-pacing.png', alt: 'CostGoblin pacing chart for one budget: the month&rsquo;s spend so far, the forecast and its likely range, the month before, and the budget as a line', width: 1440, height: 680 },
    ],
    questions: [
      'Where will this month&rsquo;s bill land?',
      'Is one service on track to cost more than last month?',
      'How wide is the range we should plan for?',
      'Which team will end the month over its usual spend?',
    ],
    how: [
      'The forecast is the spend so far plus the recent daily run rate, the median of the latest days, for each day that is left. The likely range comes from how much those recent days varied. A period that has already ended simply returns its actual total.',
      'It reads the same filters as the dashboard it sits on, so a forecast can be for one team, one account or one service. Budgets builds on it: every budget is checked against this month-end figure.',
    ],
    tools: ['get_spend_forecast'],
    related: ['budgets', 'dashboards', 'baselines'],
    anchors: [],
  },

  budgets: {
    title: 'Monthly cloud budgets checked against the forecast',
    metaDescription: 'Give each team, account or service a monthly cloud budget, checked against a month-end forecast so you hear about an overrun while there is still time to act.',
    headline: 'Budgets that know where the month is heading',
    lede: 'Budgets gives a team, an account or a service a monthly budget and checks it against the month-end forecast, not just the spend so far. A budget reads at risk or forecast over while there is still time to do something about it.',
    shots: [
      { src: 'budgets.png', alt: 'CostGoblin budgets page: one card per service with the spend so far, the month-end forecast, its likely range and a standing such as At risk or Forecast over budget', width: 1440, height: 900 },
      { src: 'budgets-suggest.png', alt: 'CostGoblin Suggest budgets dialog: a proposed monthly budget for each of the ten costliest services, from their average month plus 10%', width: 1440, height: 900 },
    ],
    questions: [
      'Which teams will go over budget this month?',
      'How much room is left in a service&rsquo;s budget?',
      'What would a sensible budget be for each of our biggest services?',
      'Is the spend pacing ahead of the budget, or behind it?',
    ],
    how: [
      'Each budget is a monthly amount for one value of a dimension: a team, an account, a service or a tag. Its card shows the spend so far, the forecast with its likely range, and where it stands: on track, at risk, forecast over, or already over.',
      'Suggest budgets drafts them for you from what each value cost in recent months, and the pacing chart lays the month&rsquo;s spend, the forecast and the month before against the budget line. Budgets needs the Forecast plugin, which it reads its month-end figures from.',
    ],
    tools: ['get_budgets'],
    related: ['forecast', 'digest', 'baselines'],
    anchors: ['feature-budgets'],
  },

  baselines: {
    title: 'Cost baselines: know the normal range of a cloud cost',
    metaDescription: 'Set a baseline on any part of your cloud bill and see when its daily cost drifts out of its normal range, with the monthly savings above the floor.',
    headline: 'The normal range of a cost, and when it drifts out of it',
    lede: 'A baseline watches one part of your bill, such as a service in one account or everything a saved view shows, and works out its normal daily range from its history. When the cost drifts above or below that band, the baseline says so, and how much it is worth per month.',
    shots: [],
    questions: [
      'Is this database costing more than it normally does?',
      'How much would we save if this service went back to its usual floor?',
      'Did last quarter&rsquo;s optimization hold, or is the cost creeping back?',
      'Which of our watched costs are drifting the most right now?',
    ],
    how: [
      'The band comes from the daily cost history: a lower and an upper percentile, with the lower one leaving out days that cost nothing, so the floor stays one you can actually reach. You can override either edge, as an amount per day or as another percentile.',
      'Each baseline compares a short rolling average of recent days with its band and reads over, under or in band. Above the band it shows the potential monthly savings of going back to the floor; below it, the savings you have realized. Baselines use the stable built-in dimensions rather than tags, so renaming a tag never makes a cost look like it drifted.',
    ],
    tools: ['list_baselines', 'get_baseline_drift'],
    related: ['digest', 'trends', 'forecast'],
    anchors: [],
  },

  tags: {
    title: 'Find untagged cloud spend',
    metaDescription: 'See which AWS and Google Cloud resources lack the tags your cost allocation reads, what they cost, and which ones can be tagged at all. Free and local.',
    headline: 'Find the spend your tags miss',
    lede: 'Tags lists the resources that lack the tags your dimensions read, such as a team or an environment tag, ranked by what they cost. It separates the ones you can tag from the ones your cloud never lets you tag, so the list is one you can act on.',
    shots: [
      { src: 'tags-missing.png', alt: 'CostGoblin missing tags view showing untagged resources grouped by actionability with cost and category data', width: 1440, height: 900 },
    ],
    questions: [
      'How much of our spend has no owner tag?',
      'Which untagged resources cost the most?',
      'Which of them can we actually tag?',
      'Who should we ask to fix the tags on an account?',
    ],
    how: [
      'Pick the tag dimension to check. Tags groups the resources missing it into actionable and likely untaggable, filters by minimum cost and by the owner a fallback rule points to, and copies a finding as text you can paste into Slack or Jira.',
      'It works from the line items of your bill, so it reports what actually cost money in the range you picked, and an empty tag counts as a missing one.',
    ],
    tools: ['query_missing_tags'],
    related: ['explorer', 'dashboards', 'findings'],
    anchors: ['feature-tags'],
  },

  commitments: {
    title: 'AWS savings plan and reservation coverage and utilization',
    metaDescription: 'Track coverage, utilization, unused commitment and the effective savings rate of your AWS savings plans and reserved instances, locally and for free.',
    headline: 'Are your reservations and savings plans paying off?',
    lede: 'Commitments shows how what you have already bought performs: coverage, utilization, unused commitment and the effective savings rate over any date range, split by service, account or tag, and a detail view for each reservation and savings plan.',
    shots: [
      { src: 'commitments.png', alt: 'CostGoblin commitments page: effective savings rate, net savings, coverage, utilization and unused commitment, with charts of covered usage and of used against unused commitment cost', width: 1440, height: 900 },
    ],
    questions: [
      'How much of our compute usage do savings plans cover?',
      'How much commitment are we paying for and not using?',
      'What rate are we really saving at, after unused commitment?',
      'Which reservation or savings plan is underused?',
    ],
    how: [
      'Coverage counts only the on-demand usage a commitment could have covered: usage of the same service, operation and pricing unit as usage one did cover in the range. Usage no commitment could ever apply to does not drag the figure down.',
      'AWS bills a commitment&rsquo;s unused cost as one line per billing period, which in a running month also holds the days not billed yet. CostGoblin spreads that line over its charge period and stops at the last full day of usage, so unused commitment for a week means that week.',
      'It needs billing files whose usage rows name the commitment that priced them: AWS FOCUS exports do, and so can other FOCUS&nbsp;1.2 files. Google Cloud bills committed use discounts as credits rather than commitment lines, so a Google Cloud workspace doesn&rsquo;t offer this plugin yet.',
    ],
    tools: [],
    related: ['findings', 'budgets', 'explorer'],
    anchors: ['feature-commitments'],
  },

  findings: {
    title: 'AWS Cost Optimization Hub savings, ranked',
    metaDescription: 'Read AWS Cost Optimization Hub recommendations on your laptop, ranked by monthly savings, with overlapping commitment options counted only once.',
    headline: 'Savings recommendations, ranked and counted once',
    lede: 'Findings reads the recommendations AWS Cost Optimization Hub exports, rightsizing, deletions, reservations and savings plans, and ranks them by monthly savings, with the effort each one takes and the resource behind it.',
    shots: [
      { src: 'cost-optimization.png', alt: 'CostGoblin cost optimization view showing AWS savings recommendations with effort badges and expandable details', width: 1440, height: 900 },
    ],
    questions: [
      'What are the biggest savings we could make on AWS?',
      'Which recommendations are quick wins?',
      'How much would rightsizing save compared with buying commitments?',
      'Which resources does each recommendation touch?',
    ],
    how: [
      'Cost Optimization Hub often suggests several options for the same thing: different terms for a commitment, or an EC2 Instance Savings Plan that a Compute Savings Plan would also cover. Findings counts one action per resource and one option per commitment pool, and scales commitment savings down by the spend the resource actions would remove, so the total is a sum you can actually reach.',
      'It reads the latest Cost Optimization Hub export in your S3 bucket, which the AWS setup guide creates beside the billing export. Filter by action type, hide the kinds you never act on, and open a finding for the full resource details.',
    ],
    tools: ['list_savings_recommendations'],
    related: ['commitments', 'tags', 'trends'],
    anchors: ['feature-optimization'],
  },

  'ai-assistant': {
    title: 'Ask an AI assistant about your cloud costs, locally',
    metaDescription: 'A local MCP server that lets Claude or any Model Context Protocol assistant query your AWS and Google Cloud costs, budgets and forecasts on your machine.',
    headline: 'Talk to your cloud costs with an AI assistant',
    lede: 'The AI assistant plugin runs a Model Context Protocol server on your machine, so an assistant such as Claude can answer questions about your bill from the same local data the app shows. It is off until you turn it on, workspace by workspace.',
    shots: [],
    questions: [
      'Ask &ldquo;why did our AWS bill go up last month?&rdquo; and get the services and accounts behind it.',
      'Ask where this month will land, and which budgets are at risk.',
      'Ask for the untagged resources of one team, or the line items behind a spike.',
      'Hand the assistant a SQL question the app has no page for.',
    ],
    how: [
      'The server runs inside CostGoblin and queries your local billing data with DuckDB. It sends nothing anywhere by itself: what your assistant does with an answer is up to the assistant you connect.',
      'Its core tools give an overview of costs, break them down by any dimension, list the values a filter can take, and return daily series and one entity&rsquo;s detail. <code>run_sql</code> takes ad-hoc SQL against a ready-made costs table. Each other plugin adds its own tools, such as the forecast, budgets, trends or missing tags, and a plugin you switch off takes its tools with it.',
    ],
    tools: ['get_cost_overview', 'query_costs', 'query_daily_costs', 'list_dimensions', 'get_filter_values', 'query_entity_detail', 'run_sql'],
    related: ['forecast', 'budgets', 'explorer'],
    anchors: ['feature-mcp-server'],
  },
};

/** What the home page's grid shows beside the plugins: parts of CostGoblin
 *  that every workspace has, so they aren't plugins and have no page. Each
 *  links to the setup section. */
export const BUILT_IN = [
  {
    id: 'dimensions',
    label: 'Dimensions',
    headline: 'Messy tags become clean dimensions, at query time',
    blurb: 'Rename, alias, group and fall back across any tag key, so <code>prod</code>, <code>Prod</code> and <code>production</code> become one value. Every change applies at once, in every view, with no re-processing.',
    href: '#get-started',
    anchors: ['feature-dimensions'],
    shot: { src: 'dimensions.png', alt: 'CostGoblin dimensions configuration showing built-in and custom tag dimensions with drag-to-reorder', width: 1440, height: 900 },
  },
  {
    id: 'sources',
    label: 'Billing sources',
    headline: 'AWS, Google Cloud, Azure, or any FOCUS&nbsp;1.2 files',
    blurb: 'Sync FOCUS&nbsp;1.2 exports from S3 and Cloud Storage, or open a folder of FOCUS files: an Azure Cost Management export, or any other vendor&rsquo;s.',
    href: '#get-started',
    anchors: ['feature-sources'],
    shot: { src: 'sources.png', alt: 'CostGoblin Add provider dialog asking which cloud you are billing on, with AWS, Google Cloud and Azure tiles and a link to open a folder of FOCUS 1.2 files', width: 1440, height: 900 },
  },
];

/** What the plugin architecture brings, under the plugins intro on the home
 *  page and on /plugins/. */
export const BENEFITS = [
  { title: 'Only what you use.', text: 'Switch plugins on and off in Settings &rsaquo; Plugins, workspace by workspace. A plugin that&rsquo;s off leaves the nav and does no work after a sync.' },
  { title: 'Matched to your bill.', text: 'A plugin your billing source can&rsquo;t feed is greyed out with the reason, so you never land on an empty page.' },
  { title: 'Nothing lost.', text: 'Switching a plugin off deletes nothing. Switch it back on and its budgets, baselines and settings are all there.' },
  { title: 'Easy to extend.', text: 'Each plugin is one folder in the <a href="https://github.com/etiennechabert/cost-goblin/tree/main/packages/plugins" target="_blank" rel="noopener">open-source repo</a>, holding everything it adds to the app, so a new one is a new folder.' },
];
