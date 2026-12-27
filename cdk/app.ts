import { App } from 'aws-cdk-lib';
import { loadSettings, stackName } from '../src/shared/settings';
import { ShopStack } from './stack';

const app = new App();
const settings = loadSettings(app.node.tryGetContext('stage') ?? 'dev');

new ShopStack(app, stackName(settings.stage), {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: settings.region },
  settings,
});
