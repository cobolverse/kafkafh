      *> kstat: report the FILE STATUS of OPEN, one READ or WRITE,
      *> and CLOSE.  KSTAT_MODE = INPUT, OUTPUT, EXTEND or IO.
      *> KSTAT_OPT = Y uses the OPTIONAL line sequential file
      *> (DD_KSTATOPT), else the record sequential DD_KSTAT.
      *> The record is only 10 bytes, to show truncation.
       IDENTIFICATION DIVISION.
       PROGRAM-ID. KSTAT.
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT F1 ASSIGN TO KSTAT
               ORGANIZATION IS SEQUENTIAL
               FILE STATUS IS WS-STATUS.
           SELECT OPTIONAL F2 ASSIGN TO KSTATOPT
               ORGANIZATION IS LINE SEQUENTIAL
               FILE STATUS IS WS-STATUS.
       DATA DIVISION.
       FILE SECTION.
       FD  F1.
       01  F1-REC                 PIC X(10).
       FD  F2.
       01  F2-REC                 PIC X(10).
       WORKING-STORAGE SECTION.
       01  WS-STATUS              PIC XX.
       01  WS-MODE                PIC X(8).
       01  WS-OPT                 PIC X.
       01  WS-OUT                 PIC X(60) VALUE SPACES.
       PROCEDURE DIVISION.
           ACCEPT WS-MODE FROM ENVIRONMENT "KSTAT_MODE"
           ACCEPT WS-OPT FROM ENVIRONMENT "KSTAT_OPT"
           IF WS-OPT = "Y"
               PERFORM WITH-F2
           ELSE
               PERFORM WITH-F1
           END-IF
           DISPLAY FUNCTION TRIM(WS-OUT)
           STOP RUN.

       WITH-F1.
           EVALUATE WS-MODE
             WHEN "INPUT"  OPEN INPUT F1
             WHEN "OUTPUT" OPEN OUTPUT F1
             WHEN "EXTEND" OPEN EXTEND F1
             WHEN OTHER    OPEN I-O F1
           END-EVALUATE
           STRING "OPEN=" WS-STATUS DELIMITED BY SIZE INTO WS-OUT
           IF WS-STATUS (1:1) = "0"
               IF WS-MODE = "INPUT"
                   READ F1 END-READ
                   STRING FUNCTION TRIM(WS-OUT) " READ=" WS-STATUS
                       " REC=" F1-REC DELIMITED BY SIZE INTO WS-OUT
               ELSE
                   MOVE "hello" TO F1-REC
                   WRITE F1-REC
                   STRING FUNCTION TRIM(WS-OUT) " WRITE=" WS-STATUS
                       DELIMITED BY SIZE INTO WS-OUT
               END-IF
               CLOSE F1
               STRING FUNCTION TRIM(WS-OUT) " CLOSE=" WS-STATUS
                   DELIMITED BY SIZE INTO WS-OUT
           END-IF.

       WITH-F2.
           EVALUATE WS-MODE
             WHEN "INPUT"  OPEN INPUT F2
             WHEN "OUTPUT" OPEN OUTPUT F2
             WHEN OTHER    OPEN EXTEND F2
           END-EVALUATE
           STRING "OPEN=" WS-STATUS DELIMITED BY SIZE INTO WS-OUT
           IF WS-STATUS (1:1) = "0"
               IF WS-MODE = "INPUT"
                   READ F2 END-READ
                   STRING FUNCTION TRIM(WS-OUT) " READ=" WS-STATUS
                       DELIMITED BY SIZE INTO WS-OUT
               ELSE
                   MOVE "hello" TO F2-REC
                   WRITE F2-REC
                   STRING FUNCTION TRIM(WS-OUT) " WRITE=" WS-STATUS
                       DELIMITED BY SIZE INTO WS-OUT
               END-IF
               CLOSE F2
               STRING FUNCTION TRIM(WS-OUT) " CLOSE=" WS-STATUS
                   DELIMITED BY SIZE INTO WS-OUT
           END-IF.
