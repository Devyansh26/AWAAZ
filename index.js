/**
 * @format
 *
 * Awaaz has two entry points into the same JS bundle:
 *  - the React component tree, for setup and inspection screens;
 *  - the headless task `AwaazAgentTask`, which is where the agent actually runs so it
 *    survives the user switching to the apps it is operating.
 */

import { AppRegistry } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';
import { awaazAgentTask } from './src/agent/agentTask';
import { AwaazAgentTaskName } from './src/agent/taskName';

AppRegistry.registerComponent(appName, () => App);
AppRegistry.registerHeadlessTask(AwaazAgentTaskName, () => awaazAgentTask);
