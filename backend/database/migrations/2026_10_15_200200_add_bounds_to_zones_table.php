<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Caja envolvente de cada zona: permite elegir candidatas con una query indexada
     * y cargar el GeoJSON solo de esas, en vez de cachear todas las zonas.
     */
    public function up(): void
    {
        Schema::table('zones', function (Blueprint $table) {
            $table->double('min_lat')->default(0)->after('area');
            $table->double('max_lat')->default(0)->after('min_lat');
            $table->double('min_lng')->default(0)->after('max_lat');
            $table->double('max_lng')->default(0)->after('min_lng');

            $table->index(['min_lat', 'max_lat', 'min_lng', 'max_lng']);
        });

        // Zonas que ya existían: se calcula su caja a partir del GeoJSON. Con el query builder y no con
        // el modelo Zone, para que la migración no dependa de cómo evolucione el código de la app.
        DB::table('zones')->select(['id', 'boundary'])->orderBy('id')->each(function ($zone) {
            DB::table('zones')->where('id', $zone->id)->update($this->boundingBox($zone->boundary));
        });
    }

    public function down(): void
    {
        Schema::table('zones', function (Blueprint $table) {
            $table->dropIndex(['min_lat', 'max_lat', 'min_lng', 'max_lng']);
            $table->dropColumn(['min_lat', 'max_lat', 'min_lng', 'max_lng']);
        });
    }

    /** Copia congelada de Zone::boundingBox() al momento de esta migración (hojas [lng, lat]). */
    private function boundingBox(?string $boundary): array
    {
        $minLng = $minLat = INF;
        $maxLng = $maxLat = -INF;
        $coordinates = json_decode((string) $boundary, true)['coordinates'] ?? [];

        array_walk_recursive($coordinates, function ($value, $index) use (&$minLng, &$minLat, &$maxLng, &$maxLat) {
            if ($index === 0) {
                $minLng = min($minLng, $value);
                $maxLng = max($maxLng, $value);
            } elseif ($index === 1) {
                $minLat = min($minLat, $value);
                $maxLat = max($maxLat, $value);
            }
        });

        return [
            'min_lat' => is_finite($minLat) ? (float) $minLat : 0.0,
            'max_lat' => is_finite($maxLat) ? (float) $maxLat : 0.0,
            'min_lng' => is_finite($minLng) ? (float) $minLng : 0.0,
            'max_lng' => is_finite($maxLng) ? (float) $maxLng : 0.0,
        ];
    }
};
