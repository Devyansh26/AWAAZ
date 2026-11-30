import {
  DarkTheme,
  NavigationContainer,
  type Theme,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React from 'react';
import { DebugScreen } from './screens/DebugScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LogsScreen } from './screens/LogsScreen';
import { OnboardingScreen } from './screens/OnboardingScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { colors } from './theme';

/** Screens and their parameters. */
export type RootStackParamList = {
  Home: undefined;
  Onboarding: undefined;
  Settings: undefined;
  Logs: undefined;
  Debug: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

const navigationTheme: Theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.background,
    card: colors.background,
    text: colors.text,
    border: colors.border,
    primary: colors.accent,
  },
};

interface RootNavigatorProps {
  /**
   * Where to start. React Navigation only reads `initialRouteName` once, so the caller
   * waits for the first status read before mounting — see `App.tsx`.
   */
  readonly initialRoute: keyof RootStackParamList;
}

/**
 * Root navigator.
 *
 * A first-run user lands on Onboarding, because without the accessibility service Awaaz
 * is inert; everyone else lands on Home and can walk back into setup at any time.
 */
export function RootNavigator({
  initialRoute,
}: RootNavigatorProps): React.JSX.Element {
  return (
    <NavigationContainer theme={navigationTheme}>
      <Stack.Navigator
        initialRouteName={initialRoute}
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen
          name="Home"
          component={HomeScreen}
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="Onboarding"
          component={OnboardingScreen}
          options={{ title: 'Setup' }}
        />
        <Stack.Screen
          name="Settings"
          component={SettingsScreen}
          options={{ title: 'Settings' }}
        />
        <Stack.Screen
          name="Logs"
          component={LogsScreen}
          options={{ title: 'Run history' }}
        />
        {/*
          Debug builds only: this screen displays the contents of other apps' windows,
          which has no business in a release build.
        */}
        {__DEV__ ? (
          <Stack.Screen
            name="Debug"
            component={DebugScreen}
            options={{ title: 'Debug' }}
          />
        ) : null}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
