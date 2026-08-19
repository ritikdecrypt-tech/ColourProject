import { useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Canvas, Group, Image, type SkImage } from '@shopify/react-native-skia';

const MIN_SCALE = 1;
const MAX_SCALE = 4.5;
const TAP_SLOP = 28;

const persistedZoom = {
  scale: 1,
  x: 0,
  y: 0,
};

type GestureSession = {
  moved: boolean;
  pinched: boolean;
  startDistance: number;
  startScale: number;
  startPageX: number;
  startPageY: number;
  lastPageX: number;
  lastPageY: number;
  startLocX: number;
  startLocY: number;
};

type Props = {
  fillImage: SkImage;
  lineImage: SkImage;
  imageWidth: number;
  imageHeight: number;
  onFill: (imageX: number, imageY: number, searchRadius: number) => void;
};

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function touchDistance(touches: readonly { pageX: number; pageY: number }[]) {
  const dx = touches[0].pageX - touches[1].pageX;
  const dy = touches[0].pageY - touches[1].pageY;
  return Math.hypot(dx, dy);
}

export function ColoringCanvas({
  fillImage,
  lineImage,
  imageWidth,
  imageHeight,
  onFill,
}: Props) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [scale, setScale] = useState(persistedZoom.scale);
  const [offset, setOffset] = useState({ x: persistedZoom.x, y: persistedZoom.y });

  const scaleRef = useRef(persistedZoom.scale);
  const offsetRef = useRef({ x: persistedZoom.x, y: persistedZoom.y });
  const boxRef = useRef(box);
  const fillRef = useRef(onFill);
  const gestureRef = useRef<GestureSession | null>(null);

  scaleRef.current = scale;
  offsetRef.current = offset;
  boxRef.current = box;
  fillRef.current = onFill;

  const drawRect = useMemo(() => {
    if (!box.width || !box.height || !imageWidth || !imageHeight) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    const imageAspect = imageWidth / imageHeight;
    const boxAspect = box.width / box.height;
    if (boxAspect > imageAspect) {
      const height = box.height;
      const width = height * imageAspect;
      return { x: (box.width - width) / 2, y: 0, width, height };
    }

    const width = box.width;
    const height = width / imageAspect;
    return { x: 0, y: (box.height - height) / 2, width, height };
  }, [box, imageWidth, imageHeight]);

  const drawRectRef = useRef(drawRect);
  drawRectRef.current = drawRect;

  const clampPan = (nextScale: number, x: number, y: number) => {
    const maxX = Math.max(0, (boxRef.current.width * (nextScale - 1)) / 2 + 24);
    const maxY = Math.max(0, (boxRef.current.height * (nextScale - 1)) / 2 + 24);
    if (nextScale <= 1.01) {
      return { x: 0, y: 0 };
    }
    return {
      x: clamp(x, -maxX, maxX),
      y: clamp(y, -maxY, maxY),
    };
  };

  const commitZoom = (nextScale: number, nextOffset: { x: number; y: number }) => {
    persistedZoom.scale = nextScale;
    persistedZoom.x = nextOffset.x;
    persistedZoom.y = nextOffset.y;
    scaleRef.current = nextScale;
    offsetRef.current = nextOffset;
    setScale(nextScale);
    setOffset(nextOffset);
  };

  const applyScale = (nextScale: number) => {
    const clamped = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    commitZoom(clamped, clampPan(clamped, offsetRef.current.x, offsetRef.current.y));
  };

  const wrapRef = useRef<View>(null);
  const originRef = useRef({ x: 0, y: 0 });

  const measureOrigin = () => {
    wrapRef.current?.measureInWindow((x, y) => {
      originRef.current = { x, y };
    });
  };

  const wrapToImage = (locationX: number, locationY: number) => {
    const { width, height } = boxRef.current;
    const rect = drawRectRef.current;
    if (!width || !height || !rect.width || !rect.height) {
      return null;
    }

    const { x: panX, y: panY } = offsetRef.current;
    const currentScale = scaleRef.current;
    const canvasX = (locationX - width / 2 - panX) / currentScale + width / 2;
    const canvasY = (locationY - height / 2 - panY) / currentScale + height / 2;

    if (
      canvasX < rect.x ||
      canvasY < rect.y ||
      canvasX > rect.x + rect.width ||
      canvasY > rect.y + rect.height
    ) {
      return null;
    }

    return {
      x: clamp(
        Math.floor(((canvasX - rect.x) / rect.width) * imageWidth),
        0,
        imageWidth - 1
      ),
      y: clamp(
        Math.floor(((canvasY - rect.y) / rect.height) * imageHeight),
        0,
        imageHeight - 1
      ),
    };
  };

  return (
    <View
      ref={wrapRef}
      collapsable={false}
      style={styles.wrap}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        measureOrigin();
        if (
          Math.abs(width - boxRef.current.width) < 0.5 &&
          Math.abs(height - boxRef.current.height) < 0.5
        ) {
          return;
        }
        setBox({ width, height });
      }}
    >
      <Canvas style={styles.canvas}>
        <Group
          origin={{ x: box.width / 2, y: box.height / 2 }}
          transform={[
            { translateX: offset.x },
            { translateY: offset.y },
            { scale },
          ]}
        >
          <Image
            image={fillImage}
            x={drawRect.x}
            y={drawRect.y}
            width={drawRect.width}
            height={drawRect.height}
            fit="fill"
          />
          <Image
            image={lineImage}
            x={drawRect.x}
            y={drawRect.y}
            width={drawRect.width}
            height={drawRect.height}
            fit="fill"
            blendMode="multiply"
          />
        </Group>
      </Canvas>

      <View
        style={StyleSheet.absoluteFill}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(event) => {
          measureOrigin();
          const { pageX, pageY, locationX, locationY } = event.nativeEvent;
          const fallbackX = pageX - originRef.current.x;
          const fallbackY = pageY - originRef.current.y;
          const inWrapX =
            Number.isFinite(locationX) &&
            locationX >= -1 &&
            locationX <= boxRef.current.width + 1;
          const inWrapY =
            Number.isFinite(locationY) &&
            locationY >= -1 &&
            locationY <= boxRef.current.height + 1;
          gestureRef.current = {
            moved: false,
            pinched: false,
            startDistance: 0,
            startScale: scaleRef.current,
            startPageX: pageX,
            startPageY: pageY,
            lastPageX: pageX,
            lastPageY: pageY,
            startLocX: inWrapX ? locationX : fallbackX,
            startLocY: inWrapY ? locationY : fallbackY,
          };
        }}
        onResponderMove={(event) => {
          const gesture = gestureRef.current;
          if (!gesture) {
            return;
          }

          const touches = event.nativeEvent.touches;
          if (touches.length >= 2) {
            const distance = touchDistance(touches);
            if (!gesture.startDistance) {
              gesture.startDistance = distance;
              gesture.startScale = scaleRef.current;
              gesture.pinched = true;
              return;
            }
            gesture.pinched = true;
            applyScale(gesture.startScale * (distance / gesture.startDistance));
            return;
          }

          const { pageX, pageY } = event.nativeEvent;
          if (
            Math.hypot(pageX - gesture.startPageX, pageY - gesture.startPageY) >
            TAP_SLOP
          ) {
            gesture.moved = true;
          }

          const dx = pageX - gesture.lastPageX;
          const dy = pageY - gesture.lastPageY;
          gesture.lastPageX = pageX;
          gesture.lastPageY = pageY;

          if (gesture.moved && scaleRef.current > 1.01) {
            commitZoom(
              scaleRef.current,
              clampPan(
                scaleRef.current,
                offsetRef.current.x + dx,
                offsetRef.current.y + dy
              )
            );
          }
        }}
        onResponderRelease={() => {
          const gesture = gestureRef.current;
          gestureRef.current = null;
          if (!gesture || gesture.pinched) {
            return;
          }
          if (gesture.moved && scaleRef.current > 1.01) {
            return;
          }

          const point = wrapToImage(gesture.startLocX, gesture.startLocY);
          if (!point) {
            return;
          }

          const rect = drawRectRef.current;
          const imagePerPixel = rect.width ? imageWidth / rect.width : 1;
          const searchRadius = Math.max(
            12,
            Math.min(36, Math.round((24 * imagePerPixel) / scaleRef.current))
          );
          fillRef.current(point.x, point.y, searchRadius);
        }}
      />

      <View style={styles.zoomBar} pointerEvents="box-none">
        <View style={styles.zoomGroup}>
          <Pressable
            onPress={() => applyScale(scaleRef.current / 1.35)}
            style={styles.zoomButton}
          >
            <Text style={styles.zoomLabel}>−</Text>
          </Pressable>
          <Text style={styles.zoomValue}>{Math.round(scale * 100)}%</Text>
          <Pressable
            onPress={() => applyScale(scaleRef.current * 1.35)}
            style={styles.zoomButton}
          >
            <Text style={styles.zoomLabel}>+</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
  },
  canvas: {
    flex: 1,
  },
  zoomBar: {
    position: 'absolute',
    right: 12,
    bottom: 12,
  },
  zoomGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 4,
  },
  zoomButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomLabel: {
    fontSize: 22,
    fontWeight: '700',
    color: '#1F3D2B',
    marginTop: -2,
  },
  zoomValue: {
    minWidth: 48,
    textAlign: 'center',
    fontWeight: '700',
    color: '#1F3D2B',
  },
});
