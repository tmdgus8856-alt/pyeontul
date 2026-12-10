# 편털 PYEONTEOL

편의점 공식 행사 목록을 검색하고, 같은 상품을 살 때 수량별 결제액을 비교하는 모바일 웹 앱입니다.

```sh
python -m pip install 'lxml>=5,<7'
python scripts/refresh.py
python -m http.server 8000
```

## 데이터와 배포

- 이마트24는 공개 행사 목록의 다음 페이지를 따라 마지막 페이지까지 읽습니다. 세븐일레븐은 1+1, 2+1, 증정, 할인 탭과 더 보기 응답을 읽으며, 일부만 읽은 경우 웹에 부분 수집으로 표시합니다.
- 카드의 행사 기간은 공식 월간 목록의 대상 월입니다. 브랜드가 공개한 개별 행사 기간이나 지점별 재고와 차이가 날 수 있습니다.
- 브랜드 간 일치는 같은 바코드 또는 바코드가 없는 항목들의 전체 상품명으로 판정합니다. 결제액에는 같은 상품의 증정 묶음만 반영합니다.
- GitHub Actions의 **Refresh and publish official catalog**는 매일 오전 5시 23분(한국시간)에 새 카탈로그를 생성합니다. 이마트24 전체 수집 실패 시 기존 사이트를 유지합니다. 자동 게시에 GitHub Pages의 GitHub Actions 게시 소스가 필요합니다.

## 협찬 슬롯

`sponsor.json`에 광고 문구와 HTTPS 광고주 주소를 설정하고 `enabled`를 켜면 검색 결과 상단에 광고 1개가 표시됩니다. 수익이 발생하려면 별도의 광고주 계약이 필요합니다.

## 검색으로 상품 사진 보완하기

상품명과 용량을 구글 또는 네이버에서 검색합니다. 상품명, 맛, 용량, 묶음 수가 모두 일치하는 상품 페이지에서 사용할 수 있는 사진을 확인한 뒤 `data/photos.json`에 등록합니다.

각 항목의 `store`와 `name`은 편털 카드에 표시되는 값입니다. `image`에는 HTTPS 이미지 주소, `source`에는 제품 상세 페이지 주소, `label`에는 사진 출처 이름을 입력합니다. 이 파일은 행사 데이터와 함께 배포되며 일일 행사 갱신과 별도로 유지됩니다.

## 편털 Android 베타

Android 프로젝트는 Capacitor에서 생성합니다. JDK 21, Node.js 22 이상, Android SDK 36이 필요합니다.

```sh
npm ci --ignore-scripts
npm test
npm run build:mobile
npx cap add android
node scripts/prepare-android.mjs
cd android
bash gradlew assembleDebug
```

이전에 생성한 Android 프로젝트를 다시 빌드할 때는 `npx cap add android` 대신 `npx cap sync android`를 사용합니다. APK는 `android/app/build/outputs/apk/debug/app-debug.apk`에 생성됩니다. GitHub Actions의 **Build Android beta**에서 검증된 테스트 APK를 내려받을 수 있습니다.

앱이 열릴 때 공개 편털의 최신 행사 데이터를 가져옵니다. 접속이 실패하면 앱에 포함된 데이터에서 유효한 행사만 표시합니다. 비교 링크는 브라우저에서 열 수 있는 공개 편털 URL로 공유합니다.
