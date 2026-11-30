<?php

namespace Tests\Feature;

use App\Models\Category;
use App\Models\User;
use App\Services\PhotoMetadataStripper;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class PhotoMetadataTest extends TestCase
{
    use RefreshDatabase;

    private function segment(int $marker, string $payload): string
    {
        return "\xFF".chr($marker).pack('n', strlen($payload) + 2).$payload;
    }

    // JPEG mínimo con JFIF, EXIF (con un "GPS" de mentira), IPTC y datos tras SOS.
    private function jpegWithMetadata(): string
    {
        return "\xFF\xD8"
            .$this->segment(0xE0, "JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
            .$this->segment(0xE1, "Exif\x00\x00GPS-33.0458,-71.6197")
            .$this->segment(0xED, 'Photoshop 3.0 IPTC-Location')
            .$this->segment(0xDB, str_repeat("\x01", 65))
            ."\xFF\xDA".pack('n', 8)."\x01\x01\x00\x00\x3F\x00"
            .'IMAGEDATA'
            ."\xFF\xD9";
    }

    public function test_stripper_removes_exif_and_iptc_but_keeps_the_image()
    {
        $clean = (new PhotoMetadataStripper)->stripJpeg($this->jpegWithMetadata());

        $this->assertNotNull($clean);
        $this->assertStringStartsWith("\xFF\xD8", $clean);
        $this->assertStringNotContainsString('Exif', $clean);
        $this->assertStringNotContainsString('GPS', $clean);
        $this->assertStringNotContainsString('IPTC', $clean);
        $this->assertStringContainsString('JFIF', $clean);
        $this->assertStringEndsWith("IMAGEDATA\xFF\xD9", $clean);
    }

    public function test_stripper_rejects_non_jpeg_or_truncated_bytes()
    {
        $stripper = new PhotoMetadataStripper;

        $this->assertNull($stripper->stripJpeg("\x89PNG\r\n"));
        $this->assertNull($stripper->stripJpeg("\xFF\xD8\xFF\xE1\x40\x00Exif"));
    }

    public function test_uploaded_jpeg_is_stored_without_exif()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create());
        $category = Category::firstOrCreate(['name' => 'basura']);

        $response = $this->postJson('/api/reports', [
            'description' => 'Basura en la orilla',
            'latitude' => -33.0458,
            'longitude' => -71.6197,
            'category_id' => $category->id,
            'photo' => UploadedFile::fake()->createWithContent('foto.jpg', $this->jpegWithMetadata()),
        ]);

        $response->assertCreated();
        $files = Storage::disk('public')->files('photos');
        $this->assertCount(1, $files);
        $stored = Storage::disk('public')->get($files[0]);
        $this->assertStringNotContainsString('Exif', $stored);
        $this->assertStringNotContainsString('GPS', $stored);
        $this->assertStringContainsString('IMAGEDATA', $stored);
    }

    private function postPhoto(UploadedFile $photo)
    {
        Sanctum::actingAs(User::factory()->create());

        return $this->postJson('/api/reports', [
            'description' => 'Basura en la orilla',
            'latitude' => -33.0458,
            'longitude' => -71.6197,
            'category_id' => Category::firstOrCreate(['name' => 'basura'])->id,
            'photo' => $photo,
        ]);
    }

    public function test_png_with_text_metadata_is_reencoded_as_jpeg_without_it()
    {
        Storage::fake('public');
        $image = imagecreatetruecolor(4, 4);
        ob_start();
        imagepng($image);
        $png = (string) ob_get_clean();
        // Chunk tEXt con un "GPS" de mentira insertado antes de IEND.
        $text = "Comment\x00GPS-33.0458,-71.6197";
        $chunk = pack('N', strlen($text)).'tEXt'.$text.pack('N', crc32('tEXt'.$text));
        $png = substr($png, 0, -12).$chunk.substr($png, -12);

        $this->postPhoto(UploadedFile::fake()->createWithContent('foto.png', $png))->assertCreated();

        $files = Storage::disk('public')->files('photos');
        $this->assertCount(1, $files);
        $this->assertStringEndsWith('.jpg', $files[0]);
        $stored = Storage::disk('public')->get($files[0]);
        $this->assertStringStartsWith("\xFF\xD8", $stored);
        $this->assertStringNotContainsString('GPS', $stored);
    }

    public function test_unreadable_jpeg_is_rejected_instead_of_stored_as_is()
    {
        Storage::fake('public');
        // Declara un segmento EXIF más largo que el archivo: el limpiador no puede recorrerlo y GD no lo lee.
        $broken = "\xFF\xD8\xFF\xE1\x40\x00Exif\x00\x00GPS-33.0458,-71.6197";

        $this->postPhoto(UploadedFile::fake()->createWithContent('foto.jpg', $broken))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('photo');

        $this->assertSame([], Storage::disk('public')->files('photos'));
    }

    private function pngOfSize(int $width, int $height): string
    {
        $image = imagecreatetruecolor($width, $height);
        ob_start();
        imagepng($image);

        return (string) ob_get_clean();
    }

    public function test_image_declaring_huge_dimensions_is_rejected_without_decoding_it()
    {
        Storage::fake('public');
        // PNG de 1×1 con la cabecera IHDR cambiada a 20000×20000: GD intentaría reservar ~1,6 GB.
        $png = $this->pngOfSize(1, 1);
        $png = substr_replace($png, pack('NN', 20000, 20000), 16, 8);

        $this->assertNull((new PhotoMetadataStripper)->reencodeAsJpeg($png));
        $this->postPhoto(UploadedFile::fake()->createWithContent('enorme.png', $png))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('photo');
        $this->assertSame([], Storage::disk('public')->files('photos'));
    }

    public function test_reencoded_image_is_scaled_down_to_the_max_side()
    {
        $jpeg = (new PhotoMetadataStripper)->reencodeAsJpeg($this->pngOfSize(3000, 1500));

        $this->assertNotNull($jpeg);
        [$width, $height] = getimagesizefromstring($jpeg);
        $this->assertSame(PhotoMetadataStripper::MAX_SIDE, $width);
        $this->assertSame(1000, $height);
    }
}
