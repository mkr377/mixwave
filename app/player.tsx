import React, { useCallback, useState } from 'react';
import { useFocusEffect, useNavigation } from 'expo-router';
import { PlayerScreenContent } from '../src/components/PlayerScreenContent';

export default function PlayerScreen(): React.ReactElement {
  const [focused, setFocused] = useState(true);
  const navigation = useNavigation();

  const handleSetRouteAnimation = useCallback(
    (animation: 'none' | 'slide_from_bottom') => {
      (
        navigation as { setOptions?: (opts: Record<string, unknown>) => void }
      ).setOptions?.({ animation });
    },
    [navigation],
  );

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => {
        setFocused(false);
      };
    }, []),
  );

  return (
    <PlayerScreenContent
      androidRouteFocused={focused}
      onSetClassicRouteAnimation={handleSetRouteAnimation}
    />
  );
}
