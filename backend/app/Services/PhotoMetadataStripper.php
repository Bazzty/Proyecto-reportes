<?php

namespace App\Services;

/**
 * Quita de un JPEG los segmentos de metadatos que pueden llevar la ubicación del teléfono:
 * APP1 (EXIF, con el GPS, y XMP) y APP13 (IPTC). Trabaja sobre los bytes, sin GD: la imagen
 * no se re-codifica, así que no pierde calidad.
 *
 * Nota: sin EXIF también se pierde la etiqueta de orientación. La app ya envía la foto
 * normalizada (expo-image-manipulator), así que solo afecta a clientes que llamen a la API directo.
 */
class PhotoMetadataStripper
{
    private const STRIPPED_MARKERS = [0xE1, 0xED]; // APP1, APP13

    /**
     * Tope de píxeles que se decodifican con GD: 16 MP (~64 MB de mapa de bits) cabe en el memory_limit
     * por defecto (128 MB) y cubre las fotos de teléfono (12 MP = 4032×3024).
     */
    public const MAX_DECODE_PIXELS = 16_000_000;

    /** Lado mayor de la imagen re-codificada. */
    public const MAX_SIDE = 2000;

    /**
     * Devuelve el JPEG sin esos segmentos, o null si los bytes no son un JPEG que se pueda recorrer
     * con seguridad (en ese caso quien llama decide qué hacer).
     */
    public function stripJpeg(string $bytes): ?string
    {
        $length = strlen($bytes);
        if ($length < 4 || $bytes[0] !== "\xFF" || $bytes[1] !== "\xD8") {
            return null;
        }

        $out = "\xFF\xD8";
        $offset = 2;

        while ($offset + 4 <= $length) {
            if ($bytes[$offset] !== "\xFF") {
                return null;
            }

            $marker = ord($bytes[$offset + 1]);

            // Relleno entre segmentos (0xFF repetido).
            if ($marker === 0xFF) {
                $offset++;

                continue;
            }

            // SOS: a partir de aquí van los datos de la imagen; se copian tal cual.
            if ($marker === 0xDA) {
                return $out.substr($bytes, $offset);
            }

            // Marcadores sin longitud (RSTn, TEM).
            if (($marker >= 0xD0 && $marker <= 0xD7) || $marker === 0x01) {
                $out .= substr($bytes, $offset, 2);
                $offset += 2;

                continue;
            }

            $segmentLength = (ord($bytes[$offset + 2]) << 8) | ord($bytes[$offset + 3]);
            if ($segmentLength < 2 || $offset + 2 + $segmentLength > $length) {
                return null;
            }

            if (! in_array($marker, self::STRIPPED_MARKERS, true)) {
                $out .= substr($bytes, $offset, 2 + $segmentLength);
            }

            $offset += 2 + $segmentLength;
        }

        return null;
    }

    /**
     * Re-codifica cualquier imagen que GD sepa leer (JPEG, PNG, GIF, WebP si GD lo soporta) como JPEG.
     * GD no copia metadatos al escribir, así que el resultado no lleva EXIF/XMP/IPTC ni chunks de texto.
     * Devuelve null si los bytes no son una imagen legible.
     */
    public function reencodeAsJpeg(string $bytes, int $quality = 85): ?string
    {
        if ($bytes === '' || ! function_exists('imagecreatefromstring')) {
            return null;
        }

        // GD decodifica la imagen entera en memoria (~4 bytes por píxel) sin mirar su tamaño: un archivo
        // de pocos MB puede declarar 20000×20000 y agotar la memoria de PHP (500). Se leen antes las
        // dimensiones de la cabecera, sin decodificar, y se rechaza lo que pase del tope.
        $size = @getimagesizefromstring($bytes);
        if ($size === false || $size[0] < 1 || $size[1] < 1 || $size[0] * $size[1] > self::MAX_DECODE_PIXELS) {
            return null;
        }

        $image = @imagecreatefromstring($bytes);
        if ($image === false) {
            return null;
        }

        // El resultado se reduce a MAX_SIDE por lado: el lienzo final queda chico en memoria (la app ya
        // envía fotos de 1200 px, así que solo afecta a clientes que llamen a la API directo).
        [$width, $height] = [imagesx($image), imagesy($image)];
        $scale = min(1, self::MAX_SIDE / max($width, $height));
        $outWidth = max(1, (int) round($width * $scale));
        $outHeight = max(1, (int) round($height * $scale));

        // Fondo blanco: un PNG/GIF con transparencia no queda con fondo negro al pasar a JPEG.
        $canvas = imagecreatetruecolor($outWidth, $outHeight);
        imagefill($canvas, 0, 0, imagecolorallocate($canvas, 255, 255, 255));
        imagecopyresampled($canvas, $image, 0, 0, 0, 0, $outWidth, $outHeight, $width, $height);
        unset($image);

        ob_start();
        $ok = imagejpeg($canvas, null, $quality);
        $jpeg = (string) ob_get_clean();

        return $ok && $jpeg !== '' ? $jpeg : null;
    }
}
