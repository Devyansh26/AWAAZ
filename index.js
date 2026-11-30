/**
 * @format
 *
 * Awaaz has two entry points into the same JS bundle:
 *  - the React component tree, for setup and inspection screens;
 *  - the headless task `AwaazAgentTask`, which is where the agent actually runs so it
 *    survives the user switching to the apps it is operating.
 */

import { AppRegistry, LogBox } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';
import { awaazAgentTask } from './src/agent/agentTask';
import { AwaazAgentTaskName } from './src/agent/taskName';
import { startTriggerListener } from './src/agent/triggerListener';

// Awaaz's own log lines go to logcat. Failures reach the user as a spoken sentence, never
// as a developer toast.
LogBox.ignoreLogs([/\[Awaaz\]/]);

// Here rather than in a component: the trigger must work after the activity is destroyed.
startTriggerListener();

AppRegistry.registerComponent(appName, () => App);
AppRegistry.registerHeadlessTask(AwaazAgentTaskName, () => awaazAgentTask);
