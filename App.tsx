import { StatusBar } from 'expo-status-bar';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  AlphaType,
  ColorType,
  Skia,
  useImage,
  type SkImage,
} from '@shopify/react-native-skia';

import { ColoringCanvas } from './ColoringCanvas';
import {
  createBlankFill,
  fillRegion,
  hexToRgb,
  prepareColoringPage,
  regionMapFromRle,
  toRgbaBytes,
  type ColoringMap,
  type RGB,
} from './floodFill';

const bakedRegionMap = require('./assets/region-map.json') as {
  width: number;
  height: number;
  backgroundId: number;
  rle: number[];
};

const coloringSource = require('./assets/9d22ea4e5629fb480e8d91a549767992.png');
const MAX_HISTORY = 25;
const ERASER: RGB = [255, 255, 255];

const PALETTE = [
  '#FFFFFF',
  '#FFF4D6',
  '#FFB6C8',
  '#F27A9A',
  '#FFC9A3',
  '#FFE066',
  '#FF9F43',
  '#A8E6CF',
  '#6BCB77',
  '#2D8A4E',
  '#7EC8E3',
  '#4A90D9',
  '#C9B6E4',
  '#8B5CF6',
  '#E0B089',
  '#8B5A2B',
  '#C5C5C5',
  '#2B2B2B',
];

function imageFromPixels(pixels: Uint8Array, width: number, height: number) {
  return Skia.Image.MakeImage(
    {
      width,
      height,
      alphaType: AlphaType.Unpremul,
      colorType: ColorType.RGBA_8888,
    },
    Skia.Data.fromBytes(new Uint8Array(pixels)),
    width * 4
  );
}

export default function App() {
  const [customUri, setCustomUri] = useState<string | null>(null);
  const sourceImage = useImage(customUri ?? coloringSource);
  const [selectedColor, setSelectedColor] = useState('#FFB6C8');
  const [eraserOn, setEraserOn] = useState(false);
  const [fillImage, setFillImage] = useState<SkImage | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [isLoadingImage, setIsLoadingImage] = useState(false);

  const pixelsRef = useRef<Uint8Array | null>(null);
  const originalPixelsRef = useRef<Uint8Array | null>(null);
  const mapRef = useRef<ColoringMap | null>(null);
  const historyRef = useRef<Uint8Array[]>([]);
  const sizeRef = useRef({ width: 0, height: 0 });
  const selectedColorRef = useRef(selectedColor);
  const eraserOnRef = useRef(eraserOn);
  selectedColorRef.current = selectedColor;
  eraserOnRef.current = eraserOn;

  const refreshImage = () => {
    const pixels = pixelsRef.current;
    const { width, height } = sizeRef.current;
    if (!pixels || !width || !height) {
      return;
    }
    const nextImage = imageFromPixels(pixels, width, height);
    if (nextImage) {
      setFillImage(nextImage);
    }
  };

  useEffect(() => {
    if (!sourceImage) {
      return;
    }

    const raster = sourceImage.makeNonTextureImage() ?? sourceImage;
    const width = raster.width();
    const height = raster.height();
    const labels =
      width === bakedRegionMap.width && height === bakedRegionMap.height
        ? regionMapFromRle(
            bakedRegionMap.width,
            bakedRegionMap.height,
            bakedRegionMap.rle,
            bakedRegionMap.backgroundId
          )
        : (() => {
            const sourcePixels = raster.readPixels(0, 0, {
              width,
              height,
              colorType: ColorType.RGBA_8888,
              alphaType: AlphaType.Unpremul,
            });
            if (!sourcePixels) {
              return null;
            }
            return prepareColoringPage(toRgbaBytes(sourcePixels), width, height);
          })();
    if (!labels) {
      return;
    }
    const fillPixels = createBlankFill(width, height);
    pixelsRef.current = fillPixels;
    originalPixelsRef.current = new Uint8Array(fillPixels);
    mapRef.current = labels;
    historyRef.current = [];
    sizeRef.current = { width, height };
    setImageSize({ width, height });
    setCanUndo(false);
    const nextImage = imageFromPixels(fillPixels, width, height);
    if (nextImage) {
      setFillImage(nextImage);
    }
    setIsLoadingImage(false);
  }, [sourceImage]);

  const pickImage = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
      });
      if (result.canceled || !result.assets?.[0]) {
        return;
      }
      setIsLoadingImage(true);
      setCustomUri(result.assets[0].uri);
    } catch (error) {
      Alert.alert(
        'Could not open photos',
        'Please allow photo access in Settings and try again.'
      );
    }
  };

  const fillAtImagePoint = (imageX: number, imageY: number, searchRadius: number) => {
    const pixels = pixelsRef.current;
    const map = mapRef.current;
    const { width, height } = sizeRef.current;
    if (!pixels || !map || !width || !height) {
      return;
    }

    const snapshot = new Uint8Array(pixels);
    const fillColor: RGB = eraserOnRef.current
      ? ERASER
      : hexToRgb(selectedColorRef.current);
    const filled = fillRegion(
      pixels,
      map,
      imageX,
      imageY,
      fillColor,
      searchRadius
    );

    if (!filled) {
      return;
    }

    historyRef.current.push(snapshot);
    if (historyRef.current.length > MAX_HISTORY) {
      historyRef.current.shift();
    }
    setCanUndo(true);
    refreshImage();
  };

  const undoLastFill = () => {
    const previous = historyRef.current.pop();
    if (!previous || !pixelsRef.current) {
      return;
    }
    pixelsRef.current.set(previous);
    setCanUndo(historyRef.current.length > 0);
    refreshImage();
  };

  const resetPicture = () => {
    if (!originalPixelsRef.current || !pixelsRef.current) {
      return;
    }
    pixelsRef.current.set(originalPixelsRef.current);
    historyRef.current = [];
    setCanUndo(false);
    refreshImage();
  };

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <Text style={styles.title}>Colour the Garden</Text>
        <Text style={styles.subtitle}>
          Pick a colour and tap a part to fill it. Use Eraser to clear one part.
          Pinch or use + / − to zoom.
        </Text>
      </View>

      <View style={styles.canvasCard}>
        {fillImage && sourceImage && imageSize.width ? (
          <ColoringCanvas
            fillImage={fillImage}
            lineImage={sourceImage}
            imageWidth={imageSize.width}
            imageHeight={imageSize.height}
            onFill={fillAtImagePoint}
          />
        ) : (
          <View style={styles.loading}>
            <ActivityIndicator color="#2D8A4E" />
            <Text style={styles.loadingText}>Loading picture…</Text>
          </View>
        )}
        {isLoadingImage && fillImage ? (
          <View style={styles.loadingOverlay}>
            <ActivityIndicator color="#2D8A4E" />
            <Text style={styles.loadingText}>Preparing your photo…</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.toolbar}>
        <Pressable onPress={pickImage} style={styles.toolButton}>
          <Text style={styles.toolLabel}>Upload Photo</Text>
        </Pressable>
        <Pressable
          onPress={() => setEraserOn(true)}
          style={[styles.toolButton, eraserOn && styles.toolButtonActive]}
        >
          <Text style={[styles.toolLabel, eraserOn && styles.toolLabelActive]}>
            Eraser
          </Text>
        </Pressable>
        <View style={styles.toolbarSpacer} />
        <Pressable
          onPress={undoLastFill}
          disabled={!canUndo}
          style={[styles.toolButton, !canUndo && styles.toolButtonDisabled]}
        >
          <Text style={[styles.toolLabel, !canUndo && styles.toolLabelDisabled]}>
            Undo
          </Text>
        </Pressable>
        <Pressable onPress={resetPicture} style={styles.toolButton}>
          <Text style={styles.toolLabel}>Reset</Text>
        </Pressable>
      </View>

      <View style={styles.paletteWrap}>
        <Text style={styles.paletteTitle}>Colours</Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.palette}
        >
          {PALETTE.map((color) => {
            const selected = !eraserOn && color === selectedColor;
            return (
              <Pressable
                key={color}
                onPress={() => {
                  setSelectedColor(color);
                  setEraserOn(false);
                }}
                style={[
                  styles.swatchOuter,
                  selected && styles.swatchOuterSelected,
                ]}
              >
                <View
                  style={[
                    styles.swatch,
                    { backgroundColor: color },
                    color === '#FFFFFF' && styles.swatchWhite,
                  ]}
                />
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F4F7F2',
    paddingTop: 58,
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  header: {
    marginBottom: 12,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: '#1F3D2B',
  },
  subtitle: {
    marginTop: 4,
    fontSize: 15,
    color: '#5C6B61',
  },
  canvasCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    overflow: 'hidden',
    shadowColor: '#1F3D2B',
    shadowOpacity: 0.08,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
  },
  loadingText: {
    color: '#5C6B61',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
  },
  toolbarSpacer: {
    flex: 1,
  },
  toolButtonActive: {
    backgroundColor: '#1F3D2B',
  },
  toolLabelActive: {
    color: '#FFFFFF',
  },
  toolButton: {
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  toolButtonDisabled: {
    opacity: 0.45,
  },
  toolLabel: {
    fontWeight: '600',
    color: '#1F3D2B',
  },
  toolLabelDisabled: {
    color: '#8A958D',
  },
  paletteWrap: {
    marginTop: 12,
  },
  paletteTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#5C6B61',
    marginBottom: 8,
    marginLeft: 4,
  },
  palette: {
    gap: 10,
    paddingVertical: 4,
    paddingRight: 8,
  },
  swatchOuter: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  swatchOuterSelected: {
    backgroundColor: '#1F3D2B',
  },
  swatch: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  swatchWhite: {
    borderWidth: 1,
    borderColor: '#D5DDD6',
  },
});
